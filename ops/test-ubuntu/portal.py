"""End-to-end Keycloak-style JWT test, only in the disposable Ubuntu guest."""
import base64
import http.server
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from test_delivery import ready, request


def run(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL if args[0] == "openssl" else None)


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def number(i):
    return b64(i.to_bytes((i.bit_length() + 7) // 8, "big"))


def encode(data):
    return b64(json.dumps(data).encode())


def check_session(token, expected):
    req = urllib.request.Request("http://127.0.0.1:8080/jmap/session",
                                 headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            assert expected and json.load(response)["accounts"]
    except urllib.error.HTTPError as error:
        assert not expected and error.code in (401, 403), error.code


def check_portal(state, work):
    issuer = "https://127.0.0.1:18443/realms/test"
    client = "test-webui"
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = private.public_key().public_numbers()
    jwks = {"keys": [{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": "test",
                     "n": number(public.n), "e": number(public.e)}]}
    doc = dict(issuer=issuer, authorization_endpoint=issuer + "/auth",
               token_endpoint=issuer + "/token", jwks_uri=issuer + "/keys",
               scopes_supported=["openid", "profile", "email"],
               response_types_supported=["code"], code_challenge_methods_supported=["S256"],
               authorization_response_iss_parameter_supported=True)

    class Provider(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps(jwks if self.path.endswith("/keys") else doc).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def issue(**overrides):
        claims = dict(iss=issuer, aud=client, sub="test-user", azp=client, typ="Bearer",
                      exp=int(time.time()) + 300, iat=int(time.time()), scope="openid profile email")
        claims.update(overrides)
        header = encode({"alg": "RS256", "kid": "test", "typ": "JWT"})
        signed = (header + "." + encode(claims)).encode()
        return signed.decode() + "." + b64(private.sign(signed, padding.PKCS1v15(), hashes.SHA256()))

    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=test-ca", "-keyout", "ca.key", "-out", "ca.pem")
    run("openssl", "req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
        "-keyout", "tls.key", "-out", "tls.csr")
    Path("ext").write_text("subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
    run("openssl", "x509", "-req", "-in", "tls.csr", "-CA", "ca.pem", "-CAkey", "ca.key",
        "-CAcreateserial", "-days", "1", "-extfile", "ext", "-out", "tls.pem")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain("tls.pem", "tls.key")
    provider = http.server.HTTPServer(("127.0.0.1", 18443), Provider)
    provider.socket = context.wrap_socket(provider.socket, server_side=True)
    threading.Thread(target=provider.serve_forever, daemon=True).start()
    address = state["username"]
    if "@" not in address:
        address += "@example.test"
    Path("portal.json").write_text(json.dumps(dict(issuer=issuer, client_id=client,
                                                    accounts={"test-user": address})))
    os.chmod(work, 0o755)
    for name in ("portal.json", "ca.pem"):
        os.chmod(name, 0o644)
    override = Path("/run/systemd/system/mailnora.service.d/portal-test.conf")
    override.parent.mkdir(exist_ok=True)
    override.write_text(f"[Service]\nEnvironment=SSL_CERT_FILE={work}/ca.pem\n"
                        f"Environment=MAILNORA_SSO_CONFIG={work}/portal.json\n")
    try:
        run("systemctl", "daemon-reload")
        run("systemctl", "restart", "mailnora")
        ready()
        metadata = json.loads(request("/api/sso"))
        assert metadata and metadata["issuer"] == issuer and "accounts" not in metadata
        assert metadata["client_id"] == client
        check_session(issue(), True)
        for bad in (dict(sub="unlinked"), dict(aud="other"), dict(azp="other"),
                    dict(typ="ID"), dict(exp=int(time.time()) - 3600)):
            check_session(issue(**bad), False)
        assert json.loads(request("/jmap/session", state["username"] + ":" + state["secret"]))["accounts"]
        print("Portal JWT, local sign-in and denied identity tests passed")
    finally:
        override.unlink()
        run("systemctl", "daemon-reload")
        run("systemctl", "restart", "mailnora")
        provider.shutdown()


if __name__ == "__main__":
    if not Path("/root/mail-state").is_file() or os.environ.get("MAILNORA_DISPOSABLE_TEST") != "1":
        raise SystemExit("Disposable guest only")
    assert json.loads(request("/api/sso")) is None
    with tempfile.TemporaryDirectory(dir="/run") as work:
        os.chdir(work)
        check_portal(json.loads(Path("/root/mail-state").read_text()), work)
        os.chdir("/")
    ready()
    assert json.loads(request("/api/sso")) is None
