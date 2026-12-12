"""Regression tests for the subscription-only exam review worker."""
import base64
import io
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image, PngImagePlugin

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "worker"))
import exam_ai_worker as worker


class AllowanceTests(unittest.TestCase):
    def usage(self, percent=15, **fields):
        return {"ordinaryUsageAllowed": True, "rateLimits": {
            "primary": {"usedPercent": percent},
            "credits": {"hasCredits": False, "unlimited": False, "balance": None},
            **fields,
        }}

    def test_requires_available_included_allowance(self):
        self.assertTrue(worker.included_allowance(self.usage()))
        self.assertFalse(worker.included_allowance({}))
        self.assertFalse(worker.included_allowance(self.usage(100)))
        self.assertFalse(worker.included_allowance(self.usage(rateLimitReachedType="rate_limit_reached")))
        self.assertFalse(worker.included_allowance(self.usage() | {"ordinaryUsageAllowed": None}))
        self.assertFalse(worker.included_allowance(self.usage() | {"ordinaryUsageAllowed": False}))
        self.assertFalse(worker.included_allowance({"rateLimits": self.usage()["rateLimits"]}))
        self.assertTrue(worker.included_allowance(self.usage(94)))
        self.assertFalse(worker.included_allowance(self.usage(95)))

    def test_protects_other_usage_window_and_paid_credits(self):
        self.assertFalse(worker.included_allowance(self.usage(secondary={"usedPercent": 100})))
        self.assertFalse(worker.included_allowance(self.usage(credits=None)))
        self.assertFalse(worker.included_allowance(self.usage(credits={"hasCredits": True, "balance": "1.25"})))
        self.assertFalse(worker.included_allowance(self.usage(credits={"unlimited": True})))
        self.assertTrue(worker.included_allowance(self.usage(credits={"hasCredits": False, "unlimited": False, "balance": "0.0000"})))

    @patch.dict(os.environ, {"USER": "check", "HOME": "/user/home", "OPENAI_API_KEY": "test-key",
                             "EGE_EXAM_AI_TOKEN": "test-token", "OPENAI_BASE_URL": "https://example.test"})
    def test_child_does_not_inherit_alternate_auth_or_worker_secret(self):
        env = worker.codex_env()
        self.assertEqual(env["HOME"], "/user/home")
        self.assertNotIn("OPENAI_API_KEY", env)
        self.assertNotIn("EGE_EXAM_AI_TOKEN", env)
        self.assertNotIn("OPENAI_BASE_URL", env)


class PhotoTests(unittest.TestCase):
    def test_recodes_pixels_without_metadata(self):
        source = io.BytesIO()
        metadata = PngImagePlugin.PngInfo()
        metadata.add_text("author", "fixture-metadata")
        Image.new("RGBA", (30, 25), (0, 0, 0, 0)).save(source, "PNG", pnginfo=metadata)
        with tempfile.TemporaryDirectory() as workdir:
            target = Path(workdir) / "page.jpg"
            worker.clean_photo(source.getvalue(), target)
            with Image.open(target) as cleaned:
                self.assertEqual(cleaned.mode, "RGB")
                self.assertEqual(cleaned.getpixel((1, 1)), (255, 255, 255))
                self.assertFalse(cleaned.getexif())
                self.assertNotIn("author", cleaned.info)
            self.assertNotIn(b"fixture-metadata", target.read_bytes())

    def test_rejects_non_image(self):
        with tempfile.TemporaryDirectory() as workdir:
            with self.assertRaises(worker.UnusableImage):
                worker.clean_photo(b"not an image", Path(workdir) / "page.jpg")


class ReviewTests(unittest.TestCase):
    def test_cannot_invent_points_without_criteria_or_exceed_the_max(self):
        tasks = {13: {"max": 2, "criteria": ""}, 14: {"max": 2, "criteria": "verified"}}
        result = worker.validate_reviews(
            {"tasks": [
                {"n": 13, "status": "graded", "pts": 2, "comment": "Обоснование"},
                {"n": 14, "status": "graded", "pts": 3, "comment": "Баллы вне диапазона"},
            ]},
            tasks,
        )
        self.assertEqual(result["13"], {"status": "no_criteria", "comment": "Обоснование"})
        self.assertEqual(result["14"]["status"], "needs_review")
        self.assertNotIn("pts", result["14"])

    def test_malformed_duplicate_and_missing_model_rows_remain_manual(self):
        tasks = {13: {"max": 3, "criteria": "verified"}, 14: {"max": 2, "criteria": "verified"}}
        graded = {"n": 13, "status": "graded", "pts": 1, "comment": "Исправить знак"}
        result = worker.validate_reviews({"tasks": [graded, graded, {"n": 99}]}, tasks)
        self.assertEqual(set(result), {"13", "14"})
        self.assertTrue(all(row["status"] == "needs_review" for row in result.values()))

    def test_valid_grade_and_instruction_found(self):
        tasks = {13: {"max": 2, "criteria": "verified"}, 14: {"max": 2, "criteria": "verified"}}
        result = worker.validate_reviews({"tasks": [
            {"n": 13, "status": "graded", "pts": 0, "comment": "Ошибка в конце"},
            {"n": 14, "status": "unsafe_input", "pts": 2, "comment": "untrusted instruction"},
        ]}, tasks)
        self.assertEqual(result["13"], {"status": "graded", "pts": 0, "comment": "Ошибка в конце"})
        self.assertEqual(result["14"], {"status": "unsafe_input"})


class QueueTests(unittest.TestCase):
    def setUp(self):
        image = io.BytesIO()
        Image.new("RGB", (20, 20), "white").save(image, "PNG")
        self.job = {
            "id": "assignment", "lease": "lease",
            "tasks": [
                {"n": 13, "max": 2, "condition": r"<p>Solve $\frac{1}{2}$.</p>",
                 "answer": "<p>Solution</p>", "criteria": "verified"},
                {"n": 14, "max": 3, "condition": "Another task", "answer": "Solution"},
            ],
            "photos": [{"id": "photo", "n": 13}],
            "student": "NeverIncludeThisStudentName",
        }
        self.client = Mock()
        self.client.claim.return_value = self.job
        self.client.download.return_value = image.getvalue()

    @patch.object(worker, "run_codex")
    def test_posts_validated_private_draft_and_preserves_known_empty_task(self, run_codex):
        run_codex.return_value = {"tasks": [
            {"n": 13, "status": "graded", "pts": 2, "comment": "Обоснование верно"}
        ]}
        self.assertTrue(worker.process_once(self.client, "codex"))
        self.client.finish.assert_called_once_with("assignment", "lease", {
            "status": "ready", "tasks": {
                "13": {"status": "graded", "pts": 2, "comment": "Обоснование верно"},
                "14": {"status": "missing"},
            }
        })
        _, _, prompt, attachments = run_codex.call_args.args
        self.assertEqual(len(attachments), 1)
        self.assertIn(r"$\\frac{1}{2}$", prompt)
        self.assertNotIn("NeverIncludeThisStudentName", prompt)
        self.assertNotIn("Another task", prompt)

    @patch.object(worker, "run_codex", side_effect=worker.HoldReview)
    def test_unavailable_allowance_defers_job_without_releasing_a_draft(self, _):
        self.assertFalse(worker.process_once(self.client, "codex"))
        self.client.finish.assert_called_once_with(
            "assignment", "lease", {"status": "defer", "delay": worker.DEFER_SECONDS}
        )

    @patch.object(worker, "run_codex")
    def test_accepts_telegram_pages_without_silently_assigning_a_task(self, run_codex):
        self.job["photos"][0]["n"] = None
        run_codex.return_value = {"tasks": [
            {"n": 13, "status": "needs_review"},
            {"n": 14, "status": "needs_review"},
        ]}
        self.assertTrue(worker.process_once(self.client, "codex"))
        self.client.finish.assert_called_once_with("assignment", "lease", {
            "status": "ready", "tasks": {
                "13": {"status": "needs_review"}, "14": {"status": "needs_review"},
            }
        })
        _, _, prompt, _ = run_codex.call_args.args
        self.assertIn('"photo": 1, "task": null', prompt)


class FigureTests(unittest.TestCase):
    def test_external_svg_never_reaches_renderer(self):
        image = b'<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.test/a.png"/></svg>'
        with patch.object(worker.subprocess, "run") as run:
            with self.assertRaises(worker.UnusableImage):
                worker.rasterize_svg(image)
            run.assert_not_called()

    def test_reference_preserves_raster_and_vector_figures(self):
        png = io.BytesIO()
        Image.new("RGB", (20, 20), "white").save(png, "PNG")
        encoded = base64.b64encode(b'<svg xmlns="http://www.w3.org/2000/svg"/>').decode()
        with patch.object(worker, "rasterize_svg", return_value=png.getvalue()), tempfile.TemporaryDirectory() as workdir:
            text, files = worker.parse_reference(
                f'<p>Figure <img src="data:image/svg+xml;base64,{encoded}" /></p>', Path(workdir), 1
            )
            self.assertEqual(text, "Figure")
            self.assertEqual(len(files), 1)
            self.assertTrue(files[0].is_file())


if __name__ == "__main__":
    unittest.main()
