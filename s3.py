"""The three S3 calls Parewa Mail needs (put, list, get), signed with AWS Signature v4."""
import datetime, hashlib, hmac, urllib.error, urllib.parse, urllib.request
import xml.etree.ElementTree as ET


class S3Error(Exception):
    pass


def _quote(text, safe=""):
    return urllib.parse.quote(text, safe=safe + "-_.~")


class Bucket:
    def __init__(self, endpoint, region, bucket, access_key, secret_key):
        self.endpoint, self.region, self.bucket = endpoint.rstrip("/"), region, bucket
        self.access_key, self.secret_key = access_key, secret_key

    def _request(self, method, key="", query=(), body=b""):
        path = f"/{self.bucket}" + (f"/{_quote(key, '/')}" if key else "")
        query_string = "&".join(f"{_quote(k)}={_quote(v)}" for k, v in sorted(query))
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        headers = {"host": urllib.parse.urlsplit(self.endpoint).netloc,
                   "x-amz-content-sha256": hashlib.sha256(body).hexdigest(), "x-amz-date": now}
        if method == "PUT":  # urllib would call it form data, which some servers then decode
            headers["content-type"] = "application/octet-stream"
        names = ";".join(sorted(headers))
        canonical = "\n".join([method, path, query_string,
                               "".join(f"{k}:{headers[k]}\n" for k in sorted(headers)),
                               names, headers["x-amz-content-sha256"]])
        scope = f"{now[:8]}/{self.region}/s3/aws4_request"
        to_sign = "\n".join(["AWS4-HMAC-SHA256", now, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        signing = ("AWS4" + self.secret_key).encode()
        for part in scope.split("/"):
            signing = hmac.digest(signing, part.encode(), "sha256")
        headers["authorization"] = (
            f"AWS4-HMAC-SHA256 Credential={self.access_key}/{scope}, SignedHeaders={names}, "
            f"Signature={hmac.new(signing, to_sign.encode(), 'sha256').hexdigest()}")
        url = self.endpoint + path + (f"?{query_string}" if query_string else "")
        request = urllib.request.Request(url, data=body if method == "PUT" else None,
                                         headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            raise S3Error(f"{method} {key or self.bucket}: HTTP {error.code} "
                          f"{error.read().decode(errors='replace')[:300]}")
        except OSError as error:
            raise S3Error(f"{method} {key or self.bucket}: {error}")

    def put(self, key, body):
        self._request("PUT", key, body=body)

    def get(self, key):
        return self._request("GET", key)

    def list(self, prefix):
        keys, token = [], None
        while True:
            query = [("list-type", "2"), ("prefix", prefix)]
            if token:
                query.append(("continuation-token", token))
            root = ET.fromstring(self._request("GET", query=query))
            ns = root.tag[:root.tag.index("}") + 1] if root.tag.startswith("{") else ""
            keys += [item.findtext(f"{ns}Key") for item in root.findall(f"{ns}Contents")]
            token = root.findtext(f"{ns}NextContinuationToken")
            if not token:
                return keys
