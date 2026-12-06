"""FR-024 / AL-225: retrieval evaluation metrics and script (no database, no model)."""
import pytest

from backend.evaluation import retrieval_eval
from backend.tests.conftest import fake_embed


def test_metrics():
    ranked, relevant = ["a", "b", "c", "d"], {"b", "d", "z"}
    assert retrieval_eval.precision_at_k(ranked, relevant, 2) == 0.5
    assert retrieval_eval.recall_at_k(ranked, relevant, 4) == pytest.approx(2 / 3)
    assert retrieval_eval.reciprocal_rank(ranked, relevant) == 0.5
    assert retrieval_eval.reciprocal_rank(["x"], relevant) == 0.0
    assert retrieval_eval.recall_at_k(ranked, set(), 3) == 0.0


async def test_evaluate_reports_all_modes(monkeypatch):
    async def embed_texts(texts):
        return [fake_embed(t) for t in texts]

    async def embed_query(text):
        return fake_embed(text)

    monkeypatch.setattr(retrieval_eval, "embed_texts", embed_texts)
    monkeypatch.setattr(retrieval_eval, "embed_query", embed_query)
    documents = {"a.txt": "Passwords must be 14 characters long.", "b.txt": "The cafeteria opens at noon."}
    questions = [
        ("How many characters must passwords have?", "a.txt", ["14 characters"]),
        ("When does the cafeteria open?", "b.txt", ["noon"]),
        ("Unanswerable", "a.txt", ["not in any document"]),
    ]
    report = await retrieval_eval.evaluate(k=1, documents=documents, questions=questions)

    assert report["questions"] == 2 and report["skipped"] == 1
    assert set(report["modes"]) == {"semantic", "keyword", "hybrid"}
    assert report["modes"]["keyword"] == {"precision": 1.0, "recall": 1.0, "mrr": 1.0}


async def test_evaluate_with_rerank_adds_mode_and_timing(monkeypatch):
    async def embed_texts(texts):
        return [fake_embed(t) for t in texts]

    async def embed_query(text):
        return fake_embed(text)

    monkeypatch.setattr(retrieval_eval, "embed_texts", embed_texts)
    monkeypatch.setattr(retrieval_eval, "embed_query", embed_query)
    monkeypatch.setattr(retrieval_eval, "score_passages",
                        lambda q, passages: [1.0 if "noon" in p else 0.0 for p in passages])
    documents = {"a.txt": "Passwords must be 14 characters long.", "b.txt": "The cafeteria opens at noon."}
    questions = [("When does the cafeteria open?", "b.txt", ["noon"])]
    report = await retrieval_eval.evaluate(k=1, documents=documents, questions=questions, rerank=True)

    assert report["modes"]["hybrid+rerank"] == {"precision": 1.0, "recall": 1.0, "mrr": 1.0}
    assert report["rerank_ms_median"] >= 0
