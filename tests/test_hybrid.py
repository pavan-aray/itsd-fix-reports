"""Offline synthetic tests. Install benchmark/requirements.txt for the Qdrant tests."""

from contextlib import closing
from importlib.util import find_spec
import json
import math
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from unittest.mock import patch

from benchmark import hybrid, run


def unit(x, y):
    return [x, y] + [0.0] * (hybrid.DIMENSIONS - 2)


class BenchmarkTest(TestCase):
    def test_document_cache_tracks_formatted_input_model_and_order(self):
        with TemporaryDirectory(dir=Path.cwd()) as folder, patch.object(hybrid, "embed") as encoder:
            path = Path(folder) / "test.sqlite3"
            encoder.return_value = [unit(1,0), unit(0,1)]
            original = ["fictional text alpha","fictional text beta"]
            old = hybrid.cached_documents(original, path, article=True)
            self.assertEqual(old, [unit(1,0),unit(0,1)])
            self.assertEqual(hybrid.cached_documents(original[::-1], path, article=True), old[::-1])
            encoder.assert_called_once_with(original, query=False, article=True)
            encoder.reset_mock()
            encoder.return_value = [unit(1,1)]
            changed = [original[1],"fictional update",original[1]]
            self.assertEqual(hybrid.cached_documents(changed,path,article=True), [old[1],unit(1,1),old[1]])
            encoder.assert_called_once_with(["fictional update"],query=False,article=True)
            with patch.object(hybrid,"ARTICLE_DIGEST","changed"):
                hybrid.cached_documents([original[0]], path, article=True)
                self.assertEqual(encoder.call_count,2)
            self.assertNotIn(original[0].encode(),path.read_bytes())
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("UPDATE documents SET vector = '[]'")
            with self.assertRaisesRegex(ValueError, "integrity"):
                hybrid.cached_documents(original, path, article=True)

    def test_incomplete_embedding_batch_does_not_commit_partial_cache(self):
        with TemporaryDirectory(dir=Path.cwd()) as folder, patch.object(hybrid, "embed") as encoder:
            path = Path(folder) / "test.sqlite3"
            encoder.return_value = [unit(1,0)]
            with self.assertRaises(ValueError):
                hybrid.cached_documents(["fiction A","fiction B"],path,article=True)
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM documents").fetchone()[0],0)

    def test_rank_fusion_has_no_missing_scores_or_duplicate_page_votes(self):
        self.assertEqual(hybrid.legacy_rrf(["b", "a"], ["a"]), ["a", "b"])
        self.assertEqual(hybrid.legacy_rrf(["b", "b"], ["a"]), ["a", "b"])
        self.assertEqual(hybrid.legacy_rrf([], ["b", "c"]), ["b", "c"])
        self.assertEqual(hybrid.legacy_rrf([], []), [])
        self.assertEqual(len(hybrid.legacy_rrf([str(i) for i in range(11)], [])), hybrid.DEPTH)

    def test_metrics_include_zero_for_misses_and_measure_regressions(self):
        self.assertIsNone(hybrid.first_rank(["bad"] * 10 + ["ok"], ["ok"]))
        self.assertEqual(hybrid.metrics([1, 2, 4, None]),
                         {"top1": 1, "top3": 2, "top10": 3, "mrr10": 0.4375})
        queries = [{"id": i, "relevant": ["a"], "kind": "literal"} for i in ("q1", "q2")]
        result, _ = hybrid.evaluate(queries, {"q1": ["a", "b"], "q2": []},
                                   {"q1": ["b"], "q2": ["a"]})
        self.assertEqual(result["all"]["gained_top1"], 1)
        self.assertEqual(result["all"]["lost_top1"], 1)

    def test_invalid_vectors_and_incomplete_batches_are_rejected(self):
        for v in [[], [1], unit(0, 0), unit(math.nan, 1), unit(math.inf, 1), unit(False, True)]:
            with self.assertRaises(ValueError):
                hybrid.check_vector(v)
        with patch.object(hybrid, "local_request", return_value={"model":hybrid.MODEL,"embeddings":[]}):
            with self.assertRaises(ValueError):
                hybrid.embed(["fiction"], query=True)

    def test_embedding_prefixes_no_truncation_and_batches(self):
        calls = []

        def reply(route, payload):
            self.assertEqual(route, "/api/embed")
            self.assertFalse(payload["truncate"])
            calls.append(payload["input"])
            return {"model":hybrid.MODEL, "embeddings":[unit(1, 2) for _ in payload["input"]]}

        with patch.object(hybrid, "local_request", side_effect=reply):
            hybrid.embed(["subject"] * (hybrid.BATCH + 1), query=False)
            hybrid.embed(["question"], query=True)
        self.assertEqual([len(batch) for batch in calls], [hybrid.BATCH, 1, 1])
        self.assertEqual(calls[0][0], "search_document: subject")
        self.assertEqual(calls[-1], ["search_query: question"])

    def test_unreviewed_fixture_and_changed_model_refused(self):
        with patch.object(Path, "read_text", return_value='{"pages":[]}'):
            with self.assertRaises(ValueError):
                run.load_fixture()
        with patch.object(hybrid, "local_request",
                          return_value={"models":[{"name":hybrid.MODEL,"digest":"other"}]}):
            with self.assertRaises(RuntimeError):
                hybrid.check_model()

    def test_replay_saved_results_with_current_scanner_and_ground_truth(self):
        data, chunks, bm25 = run.prepare()
        saved = json.loads((run.HERE / "results.json").read_text(encoding="utf-8"))
        self.assertEqual(hybrid.corpus_id(chunks), saved["collection"])
        self.assertEqual(saved["fixture_sha256"], run.FIXTURE)
        cosine = {row["id"]: row["rankings"]["cosine"] for row in saved["details"]}
        summary, details = hybrid.evaluate(data["queries"], bm25, cosine)
        self.assertEqual(details, saved["details"])
        self.assertEqual(summary, saved["summary"])
        self.assertEqual(summary["all"]["questions"], len(data["queries"]))


@skipUnless(find_spec("qdrant_client"), "requires isolated benchmark dependencies")
class QdrantTest(TestCase):
    def test_incremental_collection_removes_inaccessible_sections_from_search(self):
        from qdrant_client import QdrantClient
        docs = [{"id": name, "title":"Sample", "body": name} for name in ("old","kept","added")]
        with TemporaryDirectory(dir=Path.cwd()) as folder, closing(QdrantClient(":memory:")) as db, \
                patch.object(hybrid,"embed",side_effect=[[unit(1,0),unit(0,1)],[unit(1,1)]]) as encoder:
            path = Path(folder) / "test.sqlite3"
            prior,_ = hybrid.build_collection(db,docs[:2],article=True,cache_path=path)
            current,_ = hybrid.build_collection(db,docs[1:],article=True,cache_path=path)
            self.assertNotEqual(prior,current)
            self.assertEqual(encoder.call_args.args[0],["title: Sample | text: added"])
            self.assertEqual(hybrid.dense_pages(db,current,unit(1,0),docs[1:]),["added","kept"])

    def test_cosine_exact_geometry_and_reopening_with_no_reembedding(self):
        from qdrant_client import QdrantClient

        chunks = [{"id": page, "title":"Example", "heading":"Intro", "text":str(i)}
                  for i, page in enumerate(("p01", "p02", "p02", "p03"))]
        vectors = [unit(1, 0), unit(3, 4), unit(0, 8), unit(-1, 0)]
        with TemporaryDirectory(dir=Path.cwd()) as root:
            with closing(QdrantClient(path=root)) as db, patch.object(hybrid, "embed", return_value=vectors):
                name, created = hybrid.build_collection(db, chunks)
                self.assertTrue(created)
            with closing(QdrantClient(path=root)) as db, patch.object(hybrid, "embed") as embed:
                self.assertEqual(hybrid.build_collection(db, chunks), (name, False))
                embed.assert_not_called()
                query = unit(10, 0)
                self.assertEqual(hybrid.dense_pages(db, name, query, chunks), ["p01", "p02", "p03"])
                hits = db.query_points(name, query=query, limit=4).points
                for hit, expected in zip(hits, (1, 0.6, 0, -1), strict=True):
                    self.assertAlmostEqual(hit.score, expected, places=5)
                    self.assertEqual(set(hit.payload), {"page"})
                with self.assertRaises(RuntimeError):
                    hybrid.verify_collection(db, name, chunks[:-1])

    def test_changed_article_or_model_separates_collections(self):
        base = hybrid.corpus_id([{"text":"alpha"}])
        self.assertNotEqual(base, hybrid.corpus_id([{"text":"beta"}]))
        with patch.object(hybrid, "MODEL_DIGEST", "changed"):
            self.assertNotEqual(base, hybrid.corpus_id([{"text":"alpha"}]))
