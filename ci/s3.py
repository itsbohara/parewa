"""CI only, run inside the moto container.

  s3.py setup            make the bucket, an upload-only user and a reading user; print their keys
  s3.py check MARKER...  stdin: the two keys as setup printed them. Check that the upload-only key can
                         only upload, and that no stored object holds a marker in the clear
"""

import json
import sys

import boto3
from botocore.exceptions import ClientError

BUCKET = "parewa-ci"


def client(service, key="setup", secret="setup"):
    return boto3.client(service, endpoint_url="https://localhost:9000", region_name="us-east-1",
                        aws_access_key_id=key, aws_secret_access_key=secret, verify="/ci/ca.pem")


def setup():
    client("s3").create_bucket(Bucket=BUCKET)
    iam = client("iam")
    allowed = {"uploader": (["s3:PutObject"], [f"arn:aws:s3:::{BUCKET}/*"]),
               "reader": (["s3:ListBucket", "s3:GetObject"],
                          [f"arn:aws:s3:::{BUCKET}", f"arn:aws:s3:::{BUCKET}/*"])}
    keys = {}
    for user, (actions, resources) in allowed.items():
        iam.create_user(UserName=user)
        iam.put_user_policy(UserName=user, PolicyName=user, PolicyDocument=json.dumps(
            {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Action": actions, "Resource": resources}]}))
        key = iam.create_access_key(UserName=user)["AccessKey"]
        keys[user] = [key["AccessKeyId"], key["SecretAccessKey"]]
    print(json.dumps(keys))


def refused(call, **arguments):
    try:
        call(**arguments)
    except ClientError as error:
        if error.response["Error"]["Code"] == "AccessDenied":
            return
        raise
    sys.exit(f"the upload-only key was allowed to call {call.__name__}")


def check(*markers):
    keys = json.load(sys.stdin)
    uploader = client("s3", *keys["uploader"])
    reader = client("s3", *keys["reader"])
    names = [item["Key"] for page in reader.get_paginator("list_objects_v2").paginate(Bucket=BUCKET)
             for item in page.get("Contents", [])]
    for part in ("/manifest.json", "/webmail/"):
        if not any(part in name for name in names):
            sys.exit(f"no object with {part} in the bucket: {names}")
    refused(uploader.list_objects_v2, Bucket=BUCKET)
    refused(uploader.get_object, Bucket=BUCKET, Key=names[0])
    refused(uploader.delete_object, Bucket=BUCKET, Key=names[0])
    for name in names:
        data = reader.get_object(Bucket=BUCKET, Key=name)["Body"].read()
        for marker in markers:
            if marker.encode() in data:
                sys.exit(f"{marker!r} is readable in {name}")
    print(f"{len(names)} objects, no marker readable; the upload-only key cannot list, read or delete")


{"setup": setup, "check": check}[sys.argv[1]](*sys.argv[2:])
