"""Inside the private network namespace of an ephemeral server only."""
import base64
import gzip
import json
import re
import ssl
import sys
import time
from urllib.request import Request, urlopen

from mailcheck import check


def request(path, auth=None, data=None):
    req = Request("http://127.0.0.1:8080" + path)
    if auth:
        req.add_header("Authorization", "Basic " + base64.b64encode(auth.encode()).decode())
    if data:
        req.add_header("Content-Type", "application/json")
        req.data = json.dumps(data).encode()
    with urlopen(req, timeout=60) as response:
        return response.read()


def ready():
    for _ in range(90):
        try:
            request("/healthz/live")
            if b"<html" in request("/admin/").lower():
                return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("WebUI unavailable")


def update(auth, obj, args):
    session = json.loads(request("/.well-known/jmap", auth))
    account = next(iter(session["accounts"]))
    result = json.loads(request("/jmap", auth, {
        "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
        "methodCalls": [[f"x:{obj}/set", {"accountId": account, **args}, "test"]],
    }))
    name, body, _ = result["methodResponses"][0]
    if name == "error" or not (body.get("updated") or body.get("created")):
        raise RuntimeError(body.get("notUpdated") or body.get("notCreated") or body.get("type"))
    return body


def setup(password):
    settings = {"defaultDomain": "example.test", "defaultHostname": "mail.example.test",
                "requestTlsCertificate": False, "generateDkimKeys": False}
    body = update("admin:" + password, "Bootstrap", {"update": {"singleton": settings}})
    return body["updated"]["singleton"]


if __name__ == "__main__":
    ready()
    state = json.load(sys.stdin)
    if "bootstrap" in state:
        state = setup(state["bootstrap"])
    elif "backup" in sys.argv:
        auth = state["username"] + ":" + state["secret"]
        update(auth, "DataRetention", {"update": {"singleton": {
            "backupTarget": {"@type": "FileSystem", "path": "/var/log/mailnora/testbackup"},
            "backupVerify": "full",
        }}})
        update(auth, "Task", {"create": {"snapshot": {
            "@type": "StoreMaintenance", "maintenanceType": "backup",
        }}})
    else:
        request("/healthz/ready")
        if "legacy" not in sys.argv:
            login = gzip.decompress(request("/login"))
            assets = set(re.findall(rb'/ui-[0-9a-f]{12}[.](?:js|css)', login))
            if len(assets) != 2 or any(not request(asset.decode()) for asset in assets):
                raise RuntimeError("Local login assets missing")
        # The test namespace has only loopback and a fresh self-signed certificate.
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        state["message"] = check("127.0.0.1", state["username"], state["secret"], 90,
                                 context, state.get("message"))
    print(json.dumps(state))
