"""A small container registry on localhost, enough to publish a release image and hand it out like ghcr.io does."""
import gzip
import hashlib
import io
import json
import tarfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MANIFEST = "application/vnd.oci.image.manifest.v1+json"
INDEX = "application/vnd.oci.image.index.v1+json"


def sha(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def layer(files):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            if data is None:
                info.type, info.linkname = tarfile.SYMTYPE, "/etc/passwd"
                tar.addfile(info)
            else:
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    return gzip.compress(out.getvalue(), mtime=0)


class Registry:
    def __init__(self):
        self.tags, self.manifests, self.blobs = {}, {}, {}
        self.requests, self.down, self.cut_short = [], False, False
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_HEAD(self):
                self.answer(body=False)

            def do_GET(self):
                self.answer(body=True)

            def answer(self, body):
                outer.requests.append((self.command, self.path))
                if outer.down:
                    return self.reply(503, b"", "text/plain", body)
                if self.path.startswith("/token"):
                    return self.reply(200, b'{"token": "anonymous"}', "application/json", body)
                if self.headers.get("Authorization") != "Bearer anonymous":
                    return self.reply(401, b"", "text/plain", body)
                kind, ref = self.path.split("/")[-2:]
                if kind == "manifests":
                    digest = outer.tags.get(ref, ref)
                    if digest not in outer.manifests:
                        return self.reply(404, b"", "text/plain", body)
                    data, media = outer.manifests[digest]
                    if media not in self.headers.get("Accept", ""):
                        return self.reply(404, b"", "text/plain", body)
                    return self.reply(200, data, media, body, digest)
                if ref in outer.blobs:
                    return self.reply(200, outer.blobs[ref], "application/octet-stream", body)
                return self.reply(404, b"", "text/plain", body)

            def reply(self, status, data, media, body, digest=None):
                self.send_response(status)
                self.send_header("Content-Type", media)
                self.send_header("Content-Length", str(len(data)))
                if digest:
                    self.send_header("Docker-Content-Digest", digest)
                self.end_headers()
                if body:
                    self.wfile.write(data[:-1] if outer.cut_short and "/v2/" in self.path else data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def put_manifest(self, tag, manifest, media=MANIFEST):
        data = json.dumps(manifest).encode()
        self.manifests[sha(data)] = (data, media)
        self.tags[tag] = sha(data)
        return sha(data)

    def publish(self, files, tag="release", layers=1):
        blob = layer(files)
        self.blobs[sha(blob)] = blob
        entry = {"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": sha(blob), "size": len(blob)}
        return self.put_manifest(tag, {"schemaVersion": 2, "mediaType": MANIFEST, "layers": [entry] * layers})
