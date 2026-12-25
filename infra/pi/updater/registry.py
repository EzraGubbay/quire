"""Reads a small release image from a container registry, anonymously, without Docker.

Nothing here is trusted: the caller checks the signature on what it gets. This module only makes sure that a download is
complete, matches its digest and stays small.
"""
import contextlib
import hashlib
import http.client
import io
import json
import re
import tarfile
import time
import urllib.error
import urllib.request
import zlib

IMAGE = ("application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json")
INDEX = ("application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
MAX_MANIFEST = 64 * 1024
MAX_LAYER = 1024 * 1024
MAX_CONTENTS = 4 * 1024 * 1024


class RegistryError(Exception):
    """The registry could not be asked. Says nothing about the release, so try again later."""


class Unusable(Exception):
    """The registry answered, but this is not a release image."""


class RegistryClient:
    def __init__(self, url, repository, names, deadline=60):
        self.url, self.repository, self.names, self.deadline = url, repository, names, deadline

    def digest(self, tag):
        """The digest a tag points to now, or None if the tag does not exist."""
        with self._open(f"manifests/{tag}", "HEAD") as answer:
            if answer is None:
                return None
            digest = answer.headers.get("Docker-Content-Digest", "")
        if not DIGEST.fullmatch(digest):
            raise RegistryError("the registry gave no digest")
        return digest

    def files(self, digest):
        """The files in the image with this digest, as {name: bytes}."""
        manifest = self._parse(self._get(f"manifests/{digest}", digest, "manifest", MAX_MANIFEST))
        blob = self._get(f"blobs/{manifest}", manifest, "layer", MAX_LAYER)
        try:
            unpacked = zlib.decompressobj(wbits=31).decompress(blob, MAX_CONTENTS + 1)
            if len(unpacked) > MAX_CONTENTS:
                raise Unusable("the contents are too large")
            with tarfile.open(fileobj=io.BytesIO(unpacked), mode="r:") as tar:
                members = tar.getmembers()
                if {m.name for m in members} != self.names:
                    raise Unusable("the image does not hold exactly the expected files")
                # A sparse file can claim any size in its header, whatever the size of the archive.
                if not all(m.isreg() and 0 <= m.size <= MAX_CONTENTS for m in members):
                    raise Unusable("the image holds something other than plain files of a sensible size")
                return {m.name: tar.extractfile(m).read() for m in members}
        except (zlib.error, tarfile.TarError, EOFError, ValueError, OverflowError) as error:
            raise Unusable(f"the layer cannot be read ({type(error).__name__})") from None

    @staticmethod
    def _parse(data):
        try:
            manifest = json.loads(data)
            if "manifests" in manifest:
                raise Unusable("the tag points to an image index, not to a single image")
            (layer,) = manifest["layers"]
            digest = layer["digest"]
        except (ValueError, KeyError, TypeError, RecursionError):
            raise Unusable("the manifest does not list exactly one layer") from None
        if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
            raise Unusable("the manifest names its layer oddly")
        return digest

    def _get(self, path, digest, what, limit):
        end = time.monotonic() + self.deadline
        data = b""
        with self._open(path, "GET") as answer:
            if answer is None:
                raise RegistryError(f"the {what} is gone from the registry")
            try:
                while chunk := answer.read1(64 * 1024):
                    data += chunk
                    if len(data) > limit:
                        raise Unusable(f"the {what} is too large")
                    if time.monotonic() > end:
                        raise RegistryError(f"the {what} was too slow to arrive")
            except (OSError, http.client.HTTPException) as error:
                raise RegistryError(f"the download of the {what} broke off ({type(error).__name__})") from None
        if "sha256:" + hashlib.sha256(data).hexdigest() != digest:
            raise RegistryError(f"the {what} does not match its digest")
        return data

    def _open(self, path, method):
        headers = {"Authorization": f"Bearer {self._token()}", "Accept": ", ".join(IMAGE + INDEX)}
        request = urllib.request.Request(f"{self.url}/v2/{self.repository}/{path}", headers=headers, method=method)
        try:
            return urllib.request.urlopen(request, timeout=20)
        except urllib.error.HTTPError as error:
            error.close()
            if error.code == 404:
                return contextlib.nullcontext()
            raise RegistryError(f"the registry answered {error.code}") from None
        except OSError as error:
            raise RegistryError(f"the registry cannot be reached ({type(error).__name__})") from None

    def _token(self):
        try:
            with urllib.request.urlopen(f"{self.url}/token?scope=repository:{self.repository}:pull", timeout=20) as answer:
                return json.loads(answer.read(MAX_MANIFEST))["token"]
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise RegistryError(f"the registry gave no anonymous access ({type(error).__name__})") from None
