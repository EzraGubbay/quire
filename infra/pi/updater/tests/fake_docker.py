#!/usr/bin/env python3
"""Stands in for `docker` in the updater's tests. World state is one JSON file; every call is written down."""
import json
import os
import sys
import time

path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "world.json")
world = json.load(open(path))
args = sys.argv[1:]


def save():
    json.dump(world, open(path + ".new", "w"))
    os.replace(path + ".new", path)


def done(code=0, text=""):
    save()
    if text:
        print(text)
    sys.exit(code)


world["calls"].append(args)
save()
if args[0] == "pull":
    if world.get("pull_fails"):
        done(1)
    world["local"].append(args[-1])
    done()
if args[0] == "tag":
    world["local"].append(args[2])
    done(0 if args[1] in world["local"] else 1)
if args[:2] == ["image", "prune"]:
    done()
if args[:2] == ["image", "inspect"]:
    done(0 if args[-1] in world["local"] else 1)
if args[0] == "inspect":
    service = args[-1].removeprefix("id-")
    container = world["containers"][service]
    container["restarts"] += not container["running"]  # a crashing container keeps restarting
    # Docker says .State.Running is true even while a crashed container waits for its restart; .State.Status does not.
    known = {
        "{{.RestartCount}}": str(container["restarts"]),
        "{{.State.Running}} {{.Config.Image}}": "true " + container["image"],
        "{{.State.Status}} {{.Config.Image}}":
            ("running " if container["running"] else "restarting ") + container["image"],
    }
    done(0, known[args[args.index("--format") + 1]])
if args[0] != "compose":
    done(64, f"unexpected: {args}")

options, rest = {}, args[1:]
while rest[0].startswith("-"):
    options[rest[0]], rest = rest[1], rest[2:]
command = rest[0]
if command in world.get("hangs", []):
    time.sleep(30)
if command == "up":
    if world.get("up_hangs"):
        world["up_hangs"] -= 1
        save()
        time.sleep(30)
    compose = json.load(open(options["-f"]))
    for name, service in compose["services"].items():
        image = service["image"]
        if image.startswith("${"):
            image = image[2:-1].split(":-")[1]
        if image not in world["local"]:
            done(1, "No such image")
        bad = image in world["broken"]
        world["containers"][name] = {"image": image, "restarts": 0, "running": not bad}
    done(1 if world.get("up_fails") else 0)
if command == "ps":
    done(0, "id-" + rest[-1] if rest[-1] in world["containers"] else "")
if command == "logs":
    done(0, "the app's last words")
if command == "exec":
    world["dumps"].append({"args": rest, "script": sys.stdin.read()})
    save()
    if world.get("dump_hangs"):
        time.sleep(30)
    done(1 if world.get("dump_fails") else 0)
if command == "restart":
    done()
done(64, f"unexpected: {args}")
