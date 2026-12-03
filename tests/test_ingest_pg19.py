import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from scripts.ingest_pg19 import inspect_text_object, run_downloader


class IngestionCacheTests(unittest.TestCase):
    def test_text_inspection_returns_utf8_bytes_and_sha256(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "book.txt"
            payload = "A book with café and æther.\n".encode("utf-8")
            path.write_bytes(payload)

            self.assertEqual(inspect_text_object(path), (len(payload), hashlib.sha256(payload).hexdigest()))

    def test_text_inspection_rejects_nul_and_invalid_utf8(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "book.txt"
            for payload, message in ((b"valid\0text", "NUL"), (b"\xff", "utf-8")):
                path.write_bytes(payload)
                with self.subTest(payload=payload), self.assertRaisesRegex(ValueError if message == "NUL" else UnicodeDecodeError, message):
                    inspect_text_object(path)

    def test_downloader_reuses_only_checksum_valid_local_text(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "train" / "12.txt"
            path.parent.mkdir()
            payload = b"verified historical text\n"
            path.write_bytes(payload)
            previous = {
                "status": "downloaded",
                "id": "12",
                "split": "train",
                "relative_path": "train/12.txt",
                "sha256": hashlib.sha256(payload).hexdigest(),
                "bytes": len(payload),
                "generation": "123",
                "etag": "etag",
            }

            with patch("scripts.ingest_pg19.subprocess.run") as download:
                result = run_downloader(Path("unused"), {"id": "12"}, root, 3, previous)

            download.assert_not_called()
            self.assertEqual(result["status"], "downloaded")
            self.assertEqual(result["download_status"], "reused_local")
            self.assertEqual(result["sha256"], previous["sha256"])

    def test_refresh_rechecks_previously_downloaded_object(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "train" / "12.txt"
            path.parent.mkdir()
            path.write_bytes(b"old verified text\n")
            payload = b"refreshed verified text\n"

            def fake_download(arguments, **_kwargs):
                destination = Path(arguments[arguments.index("--output") + 1])
                destination.write_bytes(payload)
                return SimpleNamespace(returncode=0, stdout=json.dumps({
                    "sha256": hashlib.sha256(payload).hexdigest(),
                    "bytes": len(payload),
                    "generation": "456",
                    "etag": "new-etag",
                    "status": "downloaded",
                }), stderr="")

            with patch("scripts.ingest_pg19.subprocess.run", side_effect=fake_download) as download:
                result = run_downloader(Path("unused"), {"id": "12"}, root, 3,
                                        {"status": "downloaded", "split": "train"}, refresh=True)

            download.assert_called_once()
            self.assertEqual(result["status"], "downloaded")
            self.assertEqual(result["sha256"], hashlib.sha256(payload).hexdigest())
            self.assertEqual(path.read_bytes(), payload)


if __name__ == "__main__":
    unittest.main()
