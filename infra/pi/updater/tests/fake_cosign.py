#!/usr/bin/env python3
"""Stands in for `cosign verify-blob`: a "signature" is the SHA-256 of the file, by the identity in the bundle."""
import hashlib
import json
import os
import sys

here = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[1:]
json.dump({"args": args, "env": sorted(os.environ)}, open(os.path.join(here, "cosign-call.json"), "w"))
assert args[0] == "verify-blob"
flags = dict(zip(args[1:-1:2], args[2:-1:2]))
if os.path.exists(os.path.join(here, "cosign-offline")):
    sys.exit("Error: tuf refresh failed")
try:
    bundle = json.load(open(flags["--bundle"]))
except ValueError:
    sys.exit("Error: bad bundle")
if bundle.get("sha") != hashlib.sha256(open(args[-1], "rb").read()).hexdigest():
    sys.exit("Error: invalid signature")
if bundle.get("identity") != flags["--certificate-identity"]:
    sys.exit("Error: none of the expected identities matched")
print("Verified OK")
