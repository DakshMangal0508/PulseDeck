import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@unittest.skipUnless(sys.platform == "win32", "Server.py imports Windows-only modules")
class ServerHelperTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._temp_dir = tempfile.TemporaryDirectory(prefix="pulsedeck-test-")
        os.environ["PULSEDECK_DATA_DIR"] = cls._temp_dir.name
        import Server  # noqa: PLC0415

        cls.server = Server

    @classmethod
    def tearDownClass(cls):
        cls._temp_dir.cleanup()

    def test_is_wireless_interface_matches_wifi_names(self):
        fn = self.server._is_wireless_interface
        self.assertTrue(fn("Wi-Fi"))
        self.assertTrue(fn("Wi-Fi 2"))
        self.assertTrue(fn("Intel Wireless-AC 9560"))
        self.assertTrue(fn("wlan0"))
        self.assertFalse(fn("Ethernet"))
        self.assertFalse(fn("vEthernet (Default Switch)"))
        self.assertFalse(fn("Bluetooth Network Connection"))

    def test_normalize_repairs_empty_visible_from_active_page(self):
        payload = self.server.PhoneDashboardSettings(
            layouts={
                "work": {
                    "order": ["player", "clock", "volume"],
                    "visible": [],
                    "active_page": "home",
                    "pages": [
                        {
                            "id": "home",
                            "name": "Home",
                            "visible": ["clock", "volume", "clock"],
                            "order": ["clock", "volume", "player"],
                        }
                    ],
                }
            }
        )
        normalized = self.server.normalize_phone_dashboard_settings(payload)
        self.assertEqual(normalized["layouts"]["work"]["visible"], ["clock", "volume"])

    def test_normalize_falls_back_to_default_cards_when_empty(self):
        payload = self.server.PhoneDashboardSettings(
            layouts={"gaming": {"order": ["player"], "visible": []}}
        )
        normalized = self.server.normalize_phone_dashboard_settings(payload)
        self.assertEqual(
            normalized["layouts"]["gaming"]["visible"],
            self.server.PHONE_DASHBOARD_DEFAULT_ORDER,
        )

    def test_normalize_deduplicates_order_and_rejects_unknown_widget(self):
        payload = self.server.PhoneDashboardSettings(
            layouts={
                "studio": {
                    "order": ["player", "player", "clock"],
                    "visible": ["player", "clock", "player"],
                }
            }
        )
        normalized = self.server.normalize_phone_dashboard_settings(payload)
        layout = normalized["layouts"]["studio"]
        self.assertEqual(layout["visible"], ["player", "clock"])
        self.assertEqual(len(layout["order"]), len(set(layout["order"])))

        bad_payload = self.server.PhoneDashboardSettings(
            layouts={"studio": {"order": ["not_a_widget"], "visible": ["not_a_widget"]}}
        )
        with self.assertRaises(HTTPException) as ctx:
            self.server.normalize_phone_dashboard_settings(bad_payload)
        self.assertEqual(ctx.exception.status_code, 422)

    def test_normalize_rejects_invalid_workspace_id(self):
        payload = self.server.PhoneDashboardSettings(
            layouts={"bad space!": {"order": ["player"], "visible": ["player"]}}
        )
        with self.assertRaises(HTTPException) as ctx:
            self.server.normalize_phone_dashboard_settings(payload)
        self.assertEqual(ctx.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
