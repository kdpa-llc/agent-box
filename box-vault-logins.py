"""Two things box-vault doesn't do: find the saved login for a site, and save a login
without its username or password in a command line on this machine.

`agent-box secret find` and `agent-box secret save --stdin` run this inside the box, as
the user agent, with python3 -c. It is not part of the image. No value is ever printed.

  find <site>         one line of JSON for each saved login on that site:
                      {"name", "host", "username": bool, "totp": bool}, newest first
  save <name> <url>   username on the first line of stdin, password on the second.
                      An entry of that name is changed, and KeePassXC keeps its old
                      values in the entry's history.
"""
import fcntl
import json
import subprocess
import sys
import urllib.parse
import xml.etree.ElementTree as ET

DIR = "/data/vault"
DB = DIR + "/vault.kdbx"


def master():
    with open(DIR + "/.master") as f:
        return f.read().strip() + "\n"


def cli(*args, extra=""):
    return subprocess.run(["keepassxc-cli", *args], input=master() + extra, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def host(url):
    url = url.strip()
    if url and "://" not in url:
        url = "https://" + url
    try:
        name = urllib.parse.urlsplit(url).hostname or ""
    except ValueError:
        name = ""
    name = name.lower().rstrip(".")
    return name[4:] if name.startswith("www.") else name


def same_site(a, b):
    return bool(a and b) and (a == b or a.endswith("." + b) or b.endswith("." + a))


def entries(group, bin_id, path=""):
    for entry in group.findall("Entry"):
        fields = {s.findtext("Key"): s.findtext("Value") or "" for s in entry.findall("String")}
        yield path + fields.get("Title", ""), fields, entry.findtext("Times/LastModificationTime") or ""
    for child in group.findall("Group"):
        if child.findtext("UUID") != bin_id:
            yield from entries(child, bin_id, path + (child.findtext("Name") or "") + "/")


def find(site):
    out = cli("export", "-q", "-f", "xml", DB)
    if out.returncode:
        sys.exit("agent-box: the vault did not open")
    root = ET.fromstring(out.stdout)
    top = root.find("Root/Group")
    found = []
    for name, fields, changed in entries(top, root.findtext("Meta/RecycleBinUUID")) if top is not None else ():
        where = host(fields.get("URL", ""))
        if name and fields.get("Password") and same_site(where, host(site)):
            totp = any(k in fields for k in ("otp", "TimeOtp-Secret-Base32", "TOTP Seed"))
            found.append((changed, {"name": name, "host": where, "username": bool(fields.get("UserName")), "totp": totp}))
    for _, item in sorted(found, key=lambda f: f[0], reverse=True):
        print(json.dumps(item))


def save(name, url):
    username = sys.stdin.readline().rstrip("\n")
    password = sys.stdin.readline().rstrip("\n")
    if not password:
        sys.exit("agent-box: empty password; nothing saved")
    with open(DIR + "/.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)   # box-vault takes the same lock
        there = cli("show", "-q", "-a", "Title", DB, name).returncode == 0
        user = ["-u", username] if username or not there else []
        done = cli("edit" if there else "add", "-q", *user, "--url", url, "-p", DB, name, extra=password + "\n")
    if done.returncode:
        sys.exit("agent-box: the vault did not take it; nothing saved")
    print("saved '%s'" % name)


if sys.argv[1] == "find":
    find(sys.argv[2])
else:
    save(sys.argv[2], sys.argv[3])
