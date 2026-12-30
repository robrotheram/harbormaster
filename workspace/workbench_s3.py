"""Read a public project bucket from the agent shell using unsigned requests."""

import json
import subprocess

import boto3
from botocore import UNSIGNED
from botocore.config import Config


def open_bucket(dataset_id):
    """Return an S3 client and bucket name. No network requests until first use."""
    dataset = json.loads(
        subprocess.check_output(["workbench-analysis", "schema", dataset_id])
    )
    if dataset["format"] != "s3":
        raise ValueError("Expected an S3 bucket dataset")
    ref = dataset["s3"]
    config = Config(
        signature_version=UNSIGNED,
        s3={
            "addressing_style": "path" if ref["path_style"] else "auto",
            "us_east_1_regional_endpoint": "regional",
        },
        connect_timeout=10,
        read_timeout=30,
        retries={"total_max_attempts": 3},
    )
    client = boto3.client(
        "s3",
        region_name=ref["region"],
        endpoint_url=ref["url"] or None,
        config=config,
    )
    return client, ref["bucket"]
