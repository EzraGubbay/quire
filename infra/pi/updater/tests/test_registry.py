import gzip
import json
import random
import socketserver
import tarfile
import threading
import time

import pytest
from fake_registry import INDEX, MANIFEST, Registry, sha
from registry import RegistryClient, RegistryError, Unusable

FILES = {"release.json": b'{"a": 1}', "release.sigstore.json": b"{}"}


@pytest.fixture
def server():
    server = Registry()
    yield server
    server.close()


@pytest.fixture
def client(server):
    return RegistryClient(server.url, "example/quire", names=set(FILES))


def test_digest_of_a_tag(server, client):
    assert client.digest("release") is None
    published = server.publish(FILES)
    assert client.digest("release") == published


def test_reads_the_two_files(server, client):
    assert client.files(server.publish(FILES)) == FILES


def test_asking_for_the_digest_downloads_nothing(server, client):
    server.publish(FILES)
    client.digest("release")
    assert [r[0] for r in server.requests if "/manifests/" in r[1]] == ["HEAD"]
    assert not [r for r in server.requests if "/blobs/" in r[1]]


def test_outage_is_not_a_verdict_about_the_release(server, client):
    digest = server.publish(FILES)
    server.down = True
    with pytest.raises(RegistryError):
        client.digest("release")
    with pytest.raises(RegistryError):
        client.files(digest)


def test_broken_off_download(server, client):
    digest = server.publish(FILES)
    server.cut_short = True
    with pytest.raises(RegistryError, match="does not match"):
        client.files(digest)


def test_altered_manifest(server, client):
    digest = server.publish(FILES)
    data, media = server.manifests[digest]
    server.manifests[digest] = (data + b" ", media)
    with pytest.raises(RegistryError, match="manifest does not match"):
        client.files(digest)


def test_altered_layer(server, client):
    digest = server.publish(FILES)
    blob = json.loads(server.manifests[digest][0])["layers"][0]["digest"]
    server.blobs[blob] += b" "
    with pytest.raises(RegistryError, match="layer does not match"):
        client.files(digest)


def test_image_index_is_refused_with_a_clear_reason(server, client):
    digest = server.put_manifest("release", {"schemaVersion": 2, "manifests": []}, INDEX)
    with pytest.raises(Unusable, match="index"):
        client.files(digest)


@pytest.mark.parametrize("files", [
    {"release.json": b"{}"},
    {**FILES, "extra": b""},
    {"release.json": None, "release.sigstore.json": b"{}"},
    {"../release.json": b"{}", "release.sigstore.json": b"{}"},
])
def test_other_contents(server, client, files):
    with pytest.raises(Unusable):
        client.files(server.publish(files))


def test_two_layers(server, client):
    with pytest.raises(Unusable, match="one layer"):
        client.files(server.publish(FILES, layers=2))


@pytest.mark.parametrize("manifest", [[], {}, {"layers": 1}, {"layers": [1]}, {"layers": [{"digest": "../../x"}]}])
def test_odd_manifests(server, client, manifest):
    with pytest.raises(Unusable):
        client.files(server.put_manifest("release", manifest))


def test_not_a_tar(server, client):
    server.blobs[sha(b"junk")] = b"junk"
    digest = server.put_manifest("release", {"mediaType": MANIFEST, "layers": [{"digest": sha(b"junk")}]})
    with pytest.raises(Unusable):
        client.files(digest)


def test_oversized_download_and_oversized_contents(server, client):
    noise = random.Random(1).randbytes(2_000_000)
    with pytest.raises(Unusable, match="large"):
        client.files(server.publish({**FILES, "release.json": noise}))
    with pytest.raises(Unusable, match="large"):  # 50 MB of zeros packs into a small download
        client.files(server.publish({**FILES, "release.json": bytes(50_000_000)}))


def header(name, size=0, kind=tarfile.REGTYPE, **fields):
    info = tarfile.TarInfo(name)
    info.size, info.type = size, kind
    return bytearray(info.tobuf(tarfile.GNU_FORMAT, **fields))


def resum(block):
    block[148:156] = b" " * 8
    block[148:156] = b"%06o\0 " % sum(block)
    return bytes(block)


def sparse():
    """A few bytes that claim to be a file of 50 GB."""
    block = header("release.json", kind=tarfile.GNUTYPE_SPARSE)
    block[483:495] = tarfile.itn(50_000_000_000, 12, tarfile.GNU_FORMAT)
    return resum(block)


def negative():
    block = header("release.json")
    block[124:136] = tarfile.itn(-512, 12, tarfile.GNU_FORMAT)
    return resum(block)


@pytest.mark.parametrize("tar", [
    sparse(), negative(),
    resum(header("x", 6, tarfile.XHDTYPE)) + b"x y=1\n" + bytes(506),
    resum(header("x", 22, tarfile.XHDTYPE)) + b"22 GNU.sparse.size=-1\n" + bytes(490) + bytes(header("release.json")),
])
def test_hostile_tar_headers(server, client, tar):
    blob = gzip.compress(tar + header("release.sigstore.json") + bytes(1024))
    server.blobs[sha(blob)] = blob
    digest = server.put_manifest("release", {"mediaType": MANIFEST, "layers": [{"digest": sha(blob)}]})
    with pytest.raises(Unusable):
        client.files(digest)


def test_deeply_nested_manifest(server, client):
    data = b"[" * 60_000
    server.manifests[sha(data)] = (data, MANIFEST)
    with pytest.raises(Unusable):
        client.files(sha(data))


def test_slow_answers_have_a_deadline():
    class Drip(socketserver.StreamRequestHandler):
        def handle(self):
            token = b"token" in self.rfile.readline()
            body = b'{"token": "x"}' if token else b"x" * 100
            self.wfile.write(b"HTTP/1.0 200 OK\r\nContent-Length: %d\r\n\r\n" % len(body))
            for byte in body:
                self.wfile.write(bytes([byte]))
                time.sleep(0 if token else 0.1)

    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Drip) as slow:
        slow.daemon_threads = True
        slow.block_on_close = False
        slow.handle_error = lambda *args: None
        threading.Thread(target=slow.serve_forever, args=(0.01,), daemon=True).start()
        client = RegistryClient(f"http://127.0.0.1:{slow.server_address[1]}", "example/quire", names=set(FILES), deadline=1)
        started = time.monotonic()
        with pytest.raises(RegistryError, match="slow"):
            client.files("sha256:" + "0" * 64)
        assert time.monotonic() - started < 5
        slow.shutdown()
