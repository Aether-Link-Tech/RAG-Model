import os
from typing import Any, List
from sqlalchemy.engine import make_url

DEFAULT_DEV_SECRET_KEY = "rag-secret-development-key-2026-auth-token-super-secure"
DEFAULT_DEV_APP_DB_PASSWORD = "rag_app_dev_password"
INSECURE_SECRET_KEYS = {
    DEFAULT_DEV_SECRET_KEY,
    "changeme",
    "secret",
    "default",
    "password",
}
MIN_SECRET_KEY_LENGTH = 32
LOCAL_DEV_ENVIRONMENTS = {"development", "dev", "local", "test", "testing"}

try:
    from pydantic_settings import BaseSettings, SettingsConfigDict
    class BaseConfig(BaseSettings):
        model_config = SettingsConfigDict(env_file=".env", extra="ignore")
except ImportError:
    from pydantic import BaseModel
    class BaseConfig(BaseModel):
        pass

class Settings(BaseConfig):
    PROJECT_NAME: str = os.getenv("PROJECT_NAME", "RAG-Model Enterprise AI")
    ENV: str = os.getenv("ENV", "development")
    DEBUG: bool = os.getenv("DEBUG", "True").lower() in ("true", "1")
    PORT: int = int(os.getenv("PORT", "8000"))
    HOST: str = os.getenv("HOST", "0.0.0.0")

    # CORS
    BACKEND_CORS_ORIGINS: List[str] = [
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:5173",
        "https://localhost",
    ]

    # Database:
    # - DATABASE_URL / MIGRATION_DATABASE_URL: privileged connection for Alembic DDL migrations
    # - APP_DATABASE_URL (or derived APP_DB_USER/APP_DB_PASSWORD): least-privilege NOBYPASSRLS login role for runtime queries
    DATABASE_URL: str = os.getenv("DATABASE_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/rag_db")
    MIGRATION_DATABASE_URL: str = os.getenv("MIGRATION_DATABASE_URL", "")
    APP_DB_USER: str = os.getenv("APP_DB_USER", "rag_app")
    APP_DB_PASSWORD: str = os.getenv("APP_DB_PASSWORD", DEFAULT_DEV_APP_DB_PASSWORD)
    APP_DATABASE_URL: str = os.getenv("APP_DATABASE_URL", "")

    # Redis
    REDIS_URL: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    CELERY_BROKER_URL: str = os.getenv(
        "CELERY_BROKER_URL", os.getenv("REDIS_URL", "redis://localhost:6379/0")
    )
    CELERY_RESULT_BACKEND: str = os.getenv(
        "CELERY_RESULT_BACKEND", os.getenv("REDIS_URL", "redis://localhost:6379/0")
    )
    CELERY_TASK_ALWAYS_EAGER: bool = os.getenv(
        "CELERY_TASK_ALWAYS_EAGER", "False"
    ).lower() in ("true", "1")
    # Processing queue (FR-087 / AL-358): documents processing at once per user (the rest
    # wait 'queued' and try again every PROCESSING_QUEUE_RETRY_SECONDS), and the processing
    # time limit: base + per 100 MB of file, at most PROCESSING_TIME_LIMIT_MAX_SECONDS.
    MAX_PROCESSING_PER_USER: int = int(os.getenv("MAX_PROCESSING_PER_USER", "2"))
    PROCESSING_QUEUE_RETRY_SECONDS: int = int(os.getenv("PROCESSING_QUEUE_RETRY_SECONDS", "15"))
    PROCESSING_TIME_LIMIT_BASE_SECONDS: int = int(os.getenv("PROCESSING_TIME_LIMIT_BASE_SECONDS", "300"))
    PROCESSING_TIME_LIMIT_PER_100MB_SECONDS: int = int(
        os.getenv("PROCESSING_TIME_LIMIT_PER_100MB_SECONDS", "60")
    )
    PROCESSING_TIME_LIMIT_MAX_SECONDS: int = int(os.getenv("PROCESSING_TIME_LIMIT_MAX_SECONDS", "1800"))

    # ChromaDB
    CHROMA_HOST: str = os.getenv("CHROMA_HOST", "localhost")
    CHROMA_PORT: int = int(os.getenv("CHROMA_PORT", "8001"))
    CHROMA_PUBLIC_COLLECTION: str = os.getenv("CHROMA_PUBLIC_COLLECTION", "public_knowledge")
    # Must contain "{user_id}"; rendered with the owner's UUID hex.
    CHROMA_PRIVATE_COLLECTION_TEMPLATE: str = os.getenv(
        "CHROMA_PRIVATE_COLLECTION_TEMPLATE", "user_{user_id}_private"
    )
    CHROMA_EMBEDDING_DIM: int = int(os.getenv("CHROMA_EMBEDDING_DIM", "768"))
    INTEGRITY_REPORT_PATH: str = os.getenv(
        "INTEGRITY_REPORT_PATH", "/data/reports/integrity-latest.json"
    )

    # Answer model providers (FR-089 / AL-368), tried in this order: the first one that answers
    # wins. Hosted APIs replace the local LLM, which made laptops lag. A provider without an
    # API key is skipped. "ollama" (local, LLM_MODEL) can still be listed for offline work.
    LLM_PROVIDERS: str = os.getenv("LLM_PROVIDERS", "groq,alibaba")
    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
    # Optional comma-separated Groq API keys tried in order (after GROQ_API_KEY) on error/429.
    GROQ_API_KEYS: str = os.getenv("GROQ_API_KEYS", "")
    GROQ_BASE_URL: str = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
    # Measured 18 Dec 2026: cites as [1] and rewrites a follow-up in ~0.3 s with reasoning off.
    # gpt-oss-120b cited as 【1】 and spent a 32-token rewrite budget on reasoning (empty output).
    GROQ_MODEL: str = os.getenv("GROQ_MODEL", "qwen/qwen3.8-27b")
    # Sent only to Groq. "none" = answer directly (no hidden reasoning). Leave empty for a model
    # without reasoning support, or Groq rejects the request.
    GROQ_REASONING_EFFORT: str = os.getenv("GROQ_REASONING_EFFORT", "none")
    # Other Groq models tried, in order, when GROQ_MODEL fails (rate or daily limit, model
    # error) and before the next provider. Each Groq model has its own limits, so the free
    # tier lasts longer. Empty = no extra Groq model.
    GROQ_FALLBACK_MODELS: str = os.getenv("GROQ_FALLBACK_MODELS", "openai/gpt-oss-120b")
    # gpt-oss has no "none" level: "low" keeps its hidden reasoning short.
    GROQ_FALLBACK_REASONING_EFFORT: str = os.getenv("GROQ_FALLBACK_REASONING_EFFORT", "low")
    # Smallest max_tokens sent to an extra Groq model (its hidden reasoning counts toward it).
    GROQ_FALLBACK_MIN_TOKENS: int = int(os.getenv("GROQ_FALLBACK_MIN_TOKENS", "512"))
    # Alibaba Cloud Model Studio, OpenAI-compatible mode. The key is region-specific: the
    # default URL is the international (Singapore) endpoint.
    ALIBABA_API_KEY: str = os.getenv("ALIBABA_API_KEY", os.getenv("DASHSCOPE_API_KEY", ""))
    ALIBABA_BASE_URL: str = os.getenv(
        "ALIBABA_BASE_URL", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
    )
    ALIBABA_MODEL: str = os.getenv("ALIBABA_MODEL", "qwen-plus")

    # Ollama: embeddings always; answers only when "ollama" is in LLM_PROVIDERS.
    OLLAMA_BASE_URL: str = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    # qwen2.5:3b answers in ~15 s on CPU; qwen3:4b spends minutes reasoning (see .env.example).
    LLM_MODEL: str = os.getenv("LLM_MODEL", "qwen2.5:3b")
    EMBEDDING_MODEL: str = os.getenv("EMBEDDING_MODEL", "nomic-embed-text")
    EMBEDDING_MODEL_VERSION: str = os.getenv(
        "EMBEDDING_MODEL_VERSION", "nomic-embed-text:v1.5"
    )
    EMBEDDING_BATCH_SIZE: int = int(os.getenv("EMBEDDING_BATCH_SIZE", "32"))
    EMBEDDING_MAX_RETRIES: int = int(os.getenv("EMBEDDING_MAX_RETRIES", "3"))
    EMBEDDING_RETRY_BASE_DELAY: float = float(
        os.getenv("EMBEDDING_RETRY_BASE_DELAY", "0.5")
    )

    # Keyword search (FR-023): BM25 parameters and the per-user index cache. The TTL is a
    # safety net for chunks written by another process; same-process writes rebuild at once.
    BM25_K1: float = float(os.getenv("BM25_K1", "1.2"))
    BM25_B: float = float(os.getenv("BM25_B", "0.75"))
    KEYWORD_INDEX_TTL_SECONDS: float = float(os.getenv("KEYWORD_INDEX_TTL_SECONDS", "300"))
    KEYWORD_INDEX_CACHE_SIZE: int = int(os.getenv("KEYWORD_INDEX_CACHE_SIZE", "64"))

    # Semantic search (FR-022 / AL-216): results returned when the caller gives no top_k,
    # and the most a caller may ask for in one request.
    RETRIEVAL_DEFAULT_TOP_K: int = int(os.getenv("RETRIEVAL_DEFAULT_TOP_K", "5"))
    RETRIEVAL_MAX_TOP_K: int = int(os.getenv("RETRIEVAL_MAX_TOP_K", "50"))

    # Hybrid search (FR-024): Reciprocal Rank Fusion constant, and how many candidates each
    # side contributes (top_k times the multiplier, at least 20).
    RRF_K: int = int(os.getenv("RRF_K", "60"))
    HYBRID_CANDIDATE_MULTIPLIER: int = int(os.getenv("HYBRID_CANDIDATE_MULTIPLIER", "4"))

    # Relevance threshold (FR-027): chunks below these are not returned by search. Values
    # from backend/evaluation/threshold_eval.py, see docs/RELEVANCE_THRESHOLD.md. 0 turns it off.
    RETRIEVAL_MIN_SIMILARITY: float = float(os.getenv("RETRIEVAL_MIN_SIMILARITY", "0.5"))
    RETRIEVAL_MIN_KEYWORD_RELEVANCE: float = float(os.getenv("RETRIEVAL_MIN_KEYWORD_RELEVANCE", "0.2"))

    # Live search limits (FR-097 / AL-407), per user, counted in Redis like the upload limits.
    # Past LIVE_SEARCH_RATE_MAX_REQUESTS searches per window the endpoint answers 429. Past
    # LIVE_SEARCH_RATE_MAX_EMBEDDINGS it searches by keyword only, because embedding calls go
    # to a paid API (AL-371). 0 turns a limit off.
    LIVE_SEARCH_RATE_WINDOW_SECONDS: int = int(os.getenv("LIVE_SEARCH_RATE_WINDOW_SECONDS", "60"))
    LIVE_SEARCH_RATE_MAX_REQUESTS: int = int(os.getenv("LIVE_SEARCH_RATE_MAX_REQUESTS", "60"))
    LIVE_SEARCH_RATE_MAX_EMBEDDINGS: int = int(os.getenv("LIVE_SEARCH_RATE_MAX_EMBEDDINGS", "30"))

    # Re-ranking (FR-026): cross-encoder applied when a request asks for rerank=true. It scores
    # the best RERANK_CANDIDATES search results and keeps top_k of them.
    RERANKER_ENABLED: bool = os.getenv("RERANKER_ENABLED", "True").lower() in ("true", "1")
    RERANKER_MODEL: str = os.getenv("RERANKER_MODEL", "BAAI/bge-reranker-v2-m3")
    RERANKER_ALLOW_DOWNLOAD: bool = os.getenv("RERANKER_ALLOW_DOWNLOAD", "True").lower() in ("true", "1")
    RERANKER_MAX_LENGTH: int = int(os.getenv("RERANKER_MAX_LENGTH", "512"))
    RERANK_CANDIDATES: int = int(os.getenv("RERANK_CANDIDATES", "20"))

    # Query rewriting (FR-029): follow-ups are rewritten into standalone questions using the
    # last REWRITE_HISTORY_TURNS turns. The LLM gets REWRITE_TIMEOUT_MS; after that, or on any
    # error, the original question is used.
    REWRITE_ENABLED: bool = os.getenv("REWRITE_ENABLED", "True").lower() in ("true", "1")
    REWRITE_HISTORY_TURNS: int = int(os.getenv("REWRITE_HISTORY_TURNS", "3"))
    REWRITE_TIMEOUT_MS: int = int(os.getenv("REWRITE_TIMEOUT_MS", "500"))
    REWRITE_ANSWER_CHARS: int = int(os.getenv("REWRITE_ANSWER_CHARS", "400"))
    REWRITE_MAX_CHARS: int = int(os.getenv("REWRITE_MAX_CHARS", "300"))
    # Short output (a question is ~10-25 tokens) and a model that stays loaded between
    # requests: both are needed to fit the 500 ms budget on a GPU (a cold start took 18 s).
    REWRITE_NUM_PREDICT: int = int(os.getenv("REWRITE_NUM_PREDICT", "32"))
    REWRITE_KEEP_ALIVE: str = os.getenv("REWRITE_KEEP_ALIVE", "30m")

    # Semantic intent router: LLM-based routing across conversational, document_query,
    # and out_of_scope modes with conversation history and document inventory awareness.
    INTENT_ROUTER_ENABLED: bool = os.getenv("INTENT_ROUTER_ENABLED", "True").lower() in ("true", "1")
    ROUTER_LLM_MODEL: str = os.getenv("ROUTER_LLM_MODEL", "")
    ROUTER_TIMEOUT_MS: int = int(os.getenv("ROUTER_TIMEOUT_MS", "10000"))
    ROUTER_NUM_PREDICT: int = int(os.getenv("ROUTER_NUM_PREDICT", "128"))
    ROUTER_KEEP_ALIVE: str = os.getenv("ROUTER_KEEP_ALIVE", "30m")
    ROUTER_HISTORY_TURNS: int = int(os.getenv("ROUTER_HISTORY_TURNS", "4"))
    ROUTER_ANSWER_CHARS: int = int(os.getenv("ROUTER_ANSWER_CHARS", "300"))
    ROUTER_MIN_CONFIDENCE: float = float(os.getenv("ROUTER_MIN_CONFIDENCE", "0.65"))
    ROUTER_DOC_LIST_LIMIT: int = int(os.getenv("ROUTER_DOC_LIST_LIMIT", "15"))

    # Multi-turn conversation history passed into ordinary conversational prompts.
    CONVERSATION_HISTORY_TURNS: int = int(os.getenv("CONVERSATION_HISTORY_TURNS", "6"))
    CONVERSATION_HISTORY_MAX_TOKENS: int = int(os.getenv("CONVERSATION_HISTORY_MAX_TOKENS", "1500"))

    # Conversation context prioritization (FR-040 / AL-337–AL-339)
    CONVERSATION_RECENT_TURNS: int = int(os.getenv("CONVERSATION_RECENT_TURNS", "6"))
    CONVERSATION_MAX_RELEVANT_TURNS: int = int(
        os.getenv("CONVERSATION_MAX_RELEVANT_TURNS", "6")
    )
    CONVERSATION_MAX_CONTEXT_TOKENS: int = int(
        os.getenv("CONVERSATION_MAX_CONTEXT_TOKENS", "1500")
    )
    CONVERSATION_MAX_HISTORY_TURNS: int = int(
        os.getenv("CONVERSATION_MAX_HISTORY_TURNS", "50")
    )
    # Question answering (Sprint 3: FR-028 / FR-030 / FR-031 / FR-046)
    # Per provider and attempt: a hanging provider must not hold up the fallback for long.
    LLM_TIMEOUT_SECONDS: float = float(os.getenv("LLM_TIMEOUT_SECONDS", "60"))
    LLM_TEMPERATURE: float = float(os.getenv("LLM_TEMPERATURE", "0.1"))
    QA_HYBRID_MIN_KEYWORD_RELEVANCE: float = float(os.getenv("QA_HYBRID_MIN_KEYWORD_RELEVANCE", "0.01"))
    # Passages kept for the answer. EP-10 used 4 for the local 3B model; with the Groq API
    # (Sprint 4) 6 passages fit easily and hybrid search adds keyword hits (#110).
    QA_RETRIEVAL_K: int = int(os.getenv("QA_RETRIEVAL_K", "6"))
    # Keep only passages within this distance of the best match (drops distractors).
    QA_RELATIVE_MARGIN: float = float(os.getenv("QA_RELATIVE_MARGIN", "0.12"))
    QA_MAX_CONTEXT_TOKENS: int = int(os.getenv("QA_MAX_CONTEXT_TOKENS", "6000"))
    # Cosine distance at or above this is "not relevant enough" to answer from (FR-032 refines it).
    # Calibrated: relevant chunks 0.12-0.45 (p90 0.42); best match of unanswerable questions 0.40-0.56.
    QA_MAX_DISTANCE: float = float(os.getenv("QA_MAX_DISTANCE", "0.55"))
    # FR-046: answers backed by fewer sources, or only weak matches, are flagged as uncertain.
    QA_UNCERTAIN_MIN_SOURCES: int = int(os.getenv("QA_UNCERTAIN_MIN_SOURCES", "2"))
    # Hallucination defence (EP-09)
    # FR-048: answer only with >= QA_MIN_EVIDENCE_CHUNKS relevant passages, or one strong passage.
    QA_MIN_EVIDENCE_CHUNKS: int = int(os.getenv("QA_MIN_EVIDENCE_CHUNKS", "2"))
    QA_STRONG_EVIDENCE_DISTANCE: float = float(os.getenv("QA_STRONG_EVIDENCE_DISTANCE", "0.5"))
    # FR-049: a statement is supported when its best match in the cited passage reaches this score.
    # Multi-document reasoning (EP-06)
    QA_MULTIDOC_FETCH: int = int(os.getenv("QA_MULTIDOC_FETCH", "30"))
    QA_MULTIDOC_PER_DOC: int = int(os.getenv("QA_MULTIDOC_PER_DOC", "3"))
    QA_MULTIDOC_MAX_DOCS: int = int(os.getenv("QA_MULTIDOC_MAX_DOCS", "4"))
    # Calibrated with nomic-embed-text: reworded same fact 0.86, conflicting number 0.96,
    # opposite rule 0.72, same topic but different point 0.62, different topic 0.44.
    QA_SAME_TOPIC_SIMILARITY: float = float(os.getenv("QA_SAME_TOPIC_SIMILARITY", "0.68"))
    QA_AGREE_SIMILARITY: float = float(os.getenv("QA_AGREE_SIMILARITY", "0.83"))
    # When the model declines although a source sentence closely matches the question, answer with that
    # sentence, quoted and cited. Calibrated: answerable questions >= 0.636, unanswerable <= 0.612.
    # Calibrated on nomic-embed-text: correct single-passage answers scored 0.64-0.72 similarity.
    QA_UNCERTAIN_MAX_DISTANCE: float = float(os.getenv("QA_UNCERTAIN_MAX_DISTANCE", "0.5"))

    # Per-user rate limit on authenticated POST /api/v1/chat/ask (0 disables).
    CHAT_RATE_LIMIT_PER_MINUTE: int = int(os.getenv("CHAT_RATE_LIMIT_PER_MINUTE", "30"))

    # Public landing page Q&A: guests ask questions over admin-approved showcase documents only.
    PUBLIC_ASK_ENABLED: bool = os.getenv("PUBLIC_ASK_ENABLED", "True").lower() in ("true", "1")
    # Guests get a few free questions per day (per IP); signing in removes the limit.
    PUBLIC_ASK_PER_MINUTE: int = int(os.getenv("PUBLIC_ASK_PER_MINUTE", "3"))
    PUBLIC_ASK_PER_DAY: int = int(os.getenv("PUBLIC_ASK_PER_DAY", "5"))
    # Safety ceiling per IP: a whole classroom on one Wi-Fi shares one public IP.
    PUBLIC_ASK_PER_IP_MINUTE: int = int(os.getenv("PUBLIC_ASK_PER_IP_MINUTE", "30"))
    PUBLIC_ASK_PER_IP_DAY: int = int(os.getenv("PUBLIC_ASK_PER_IP_DAY", "150"))
    PUBLIC_QUESTION_MAX_CHARS: int = int(os.getenv("PUBLIC_QUESTION_MAX_CHARS", "500"))
    # Guests see an excerpt around the highlighted sentence, never a whole chunk (no document rebuild).
    PUBLIC_SOURCE_MAX_CHARS: int = int(os.getenv("PUBLIC_SOURCE_MAX_CHARS", "400"))

    # Security
    SECRET_KEY: str = os.getenv("SECRET_KEY", DEFAULT_DEV_SECRET_KEY)
    ALGORITHM: str = os.getenv("ALGORITHM", "HS256")
    ACCESS_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "1440"))
    JWT_ISSUER: str = os.getenv("JWT_ISSUER", "aether-link-rag")
    JWT_AUDIENCE: str = os.getenv("JWT_AUDIENCE", "aether-link-rag-api")
    REFRESH_TOKEN_EXPIRE_DAYS: int = int(os.getenv("REFRESH_TOKEN_EXPIRE_DAYS", "7"))

    # PII encryption at rest (FR-007): AES-256-GCM key and a separate HMAC key for
    # equality lookups (blind index). Base64-encoded 32-byte values. In local
    # development they are derived from SECRET_KEY when unset; elsewhere they are required.
    PII_ENCRYPTION_KEY: str = os.getenv("PII_ENCRYPTION_KEY", "")
    PII_INDEX_KEY: str = os.getenv("PII_INDEX_KEY", "")

    # Firebase Admin SDK (server-side only; optional in Phase 1 foundation).
    # FIREBASE_PRIVATE_KEY may use literal '\n' escapes in single-line .env files.
    FIREBASE_PROJECT_ID: str = os.getenv("FIREBASE_PROJECT_ID", "")
    FIREBASE_CLIENT_EMAIL: str = os.getenv("FIREBASE_CLIENT_EMAIL", "")
    FIREBASE_PRIVATE_KEY: str = os.getenv("FIREBASE_PRIVATE_KEY", "")

    # Security audit log (FR-069)
    AUDIT_LOG_RETENTION_DAYS: int = int(os.getenv("AUDIT_LOG_RETENTION_DAYS", "90"))

    # Automatic quarantine (FR-074 / AL-267). A quarantined account cannot sign in or
    # change data, but its documents are kept for review until an admin decides.
    AUTO_QUARANTINE_ON_MALWARE: bool = os.getenv("AUTO_QUARANTINE_ON_MALWARE", "True").lower() in ("true", "1")
    # Suspicious upload rejections (bad extension, MIME or file signature, unsafe path)
    # allowed within the window before the account is quarantined. 0 turns it off.
    AUTO_QUARANTINE_REJECTION_LIMIT: int = int(os.getenv("AUTO_QUARANTINE_REJECTION_LIMIT", "5"))
    AUTO_QUARANTINE_WINDOW_MINUTES: int = int(os.getenv("AUTO_QUARANTINE_WINDOW_MINUTES", "10"))

    # Uploads
    UPLOAD_DIR: str = os.getenv("UPLOAD_DIR", "uploads")
    # FR-085 / AL-352: up to 1 GB per file for the testing phase (production can lower it in .env).
    MAX_UPLOAD_BYTES: int = int(os.getenv("MAX_UPLOAD_BYTES", str(1024 * 1024 * 1024)))
    # Multi-file uploads (FR-087 / AL-357). Files allowed in one batch pre-check, and the
    # total size of a user's documents (0 = no storage limit).
    UPLOAD_BATCH_MAX_FILES: int = int(os.getenv("UPLOAD_BATCH_MAX_FILES", "10"))
    MAX_USER_STORAGE_BYTES: int = int(os.getenv("MAX_USER_STORAGE_BYTES", str(1024 * 1024 * 1024)))
    # Per-user upload rate limits, answered with HTTP 429 + Retry-After (0 turns a limit off).
    UPLOAD_RATE_MAX_FILES: int = int(os.getenv("UPLOAD_RATE_MAX_FILES", "20"))
    UPLOAD_RATE_FILES_WINDOW_MINUTES: int = int(os.getenv("UPLOAD_RATE_FILES_WINDOW_MINUTES", "10"))
    UPLOAD_RATE_MAX_BYTES: int = int(os.getenv("UPLOAD_RATE_MAX_BYTES", str(2 * 1024 * 1024 * 1024)))
    UPLOAD_RATE_BYTES_WINDOW_MINUTES: int = int(os.getenv("UPLOAD_RATE_BYTES_WINDOW_MINUTES", "60"))
    CLAMAV_HOST: str = os.getenv("CLAMAV_HOST", "localhost")
    CLAMAV_PORT: int = int(os.getenv("CLAMAV_PORT", "3310"))
    # FR-085 / AL-352: streaming and scanning a 1 GB file takes minutes, not seconds.
    CLAMAV_TIMEOUT_SECONDS: int = int(os.getenv("CLAMAV_TIMEOUT_SECONDS", "600"))
    CLAMAV_QUARANTINE_DIR: str = os.getenv(
        "CLAMAV_QUARANTINE_DIR", "quarantine"
    )
    # Token-based, section-aware chunker (FR-016, services/text_chunking.py)
    CHUNK_SIZE_TOKENS: int = int(os.getenv("CHUNK_SIZE_TOKENS", "400"))
    CHUNK_OVERLAP_TOKENS: int = int(os.getenv("CHUNK_OVERLAP_TOKENS", "80"))

    # Parser Sandbox (FR-067 / AL-163 / AL-164)
    PARSER_SANDBOX_ENABLED: bool = os.getenv("PARSER_SANDBOX_ENABLED", "True").lower() in ("true", "1")
    PARSER_DOCKER_IMAGE: str = os.getenv("PARSER_DOCKER_IMAGE", "rag-parser-sandbox:latest")
    # FR-085 / AL-352: limits sized for a 1 GB upload. In stdin mode the whole file sits in the
    # /tmp tmpfs, and tmpfs pages count against the container's memory, so the memory limit has
    # to cover the tmpfs plus the parser's own memory.
    PARSER_MEMORY_LIMIT: str = os.getenv("PARSER_MEMORY_LIMIT", "2g")
    PARSER_TMPFS_SIZE: str = os.getenv("PARSER_TMPFS_SIZE", "1200m")
    PARSER_CPU_LIMIT: str = os.getenv("PARSER_CPU_LIMIT", "1.0")
    PARSER_TIMEOUT_SECONDS: int = int(os.getenv("PARSER_TIMEOUT_SECONDS", "600"))
    PARSER_MAX_OUTPUT_BYTES: int = int(os.getenv("PARSER_MAX_OUTPUT_BYTES", str(200 * 1024 * 1024)))
    # "stdin" (default): stream the file through stdin (-i) with no host bind-mount.
    # "mount": bind-mount the file read-only (requires container UID 10001 read access).
    PARSER_INPUT_MODE: str = os.getenv("PARSER_INPUT_MODE", "stdin")
    # Layout mode returns embedded images as base64 (FR-058), so it needs a larger cap.
    PARSER_LAYOUT_MAX_OUTPUT_BYTES: int = int(os.getenv("PARSER_LAYOUT_MAX_OUTPUT_BYTES", str(400 * 1024 * 1024)))
    # Safe preview copy (FR-091 / AL-376): up to 30 MB, base64 in JSON (about 40 MB).
    PARSER_PREVIEW_MAX_OUTPUT_BYTES: int = int(os.getenv("PARSER_PREVIEW_MAX_OUTPUT_BYTES", str(48 * 1024 * 1024)))

    # OCR of images inside PDF / DOCX (FR-058 – FR-063), delegated to the Whisper OCR service.
    OCR_ENABLED: bool = os.getenv("OCR_ENABLED", "False").lower() in ("true", "1")
    WHISPER_OCR_URL: str = os.getenv("WHISPER_OCR_URL", "http://whisper:9000")
    OCR_PIPELINE: str = os.getenv("OCR_PIPELINE", "adaptive")
    OCR_ADAPTIVE_LANG: str = os.getenv("OCR_ADAPTIVE_LANG", "eng")
    OCR_ADAPTIVE_FORMAT: str = os.getenv("OCR_ADAPTIVE_FORMAT", "markdown")
    # FR-085 / AL-352: total OCR time per document; a large PDF can hold hundreds of images.
    OCR_DOCUMENT_BUDGET_SECONDS: float = float(os.getenv("OCR_DOCUMENT_BUDGET_SECONDS", "300"))
    # AL-421: one image per batch, so the budget is checked before every image. A running
    # batch cannot be interrupted, and a 4-image batch takes minutes on CPU.
    OCR_BATCH_SIZE: int = int(os.getenv("OCR_BATCH_SIZE", "1"))
    # FR-084 / AL-344: an uploaded image needs at least this many letters/digits of OCR text
    # to be indexed; below it the upload fails with "not enough readable text".
    IMAGE_MIN_TEXT_CHARS: int = int(os.getenv("IMAGE_MIN_TEXT_CHARS", "20"))

    # Speech-to-Text (faster-whisper), delegated to the internal rag_whisper_voice container.
    # The rag_whisper container is OCR only since AL-426, so there is no fallback to WHISPER_OCR_URL.
    STT_ENABLED: bool = os.getenv("STT_ENABLED", "True").lower() in ("true", "1")
    WHISPER_STT_URL: str = ""
    STT_TIMEOUT_SECONDS: float = float(os.getenv("STT_TIMEOUT_SECONDS", "60"))
    STT_MAX_UPLOAD_BYTES: int = int(os.getenv("STT_MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))

    # Text-to-Speech for live voice (Kokoro in the rag_whisper_voice container). When the TTS
    # service is missing or fails, the frontend falls back to the browser's built-in voice.
    TTS_ENABLED: bool = os.getenv("TTS_ENABLED", "True").lower() in ("true", "1")
    WHISPER_TTS_URL: str = ""
    TTS_TIMEOUT_SECONDS: float = float(os.getenv("TTS_TIMEOUT_SECONDS", "30"))
    TTS_MAX_CHARS: int = int(os.getenv("TTS_MAX_CHARS", "600"))
    # Live voice speaks an answer sentence by sentence, so one answer is several requests.
    TTS_RATE_LIMIT_PER_MINUTE: int = int(os.getenv("TTS_RATE_LIMIT_PER_MINUTE", "120"))

    @property
    def whisper_stt_url(self) -> str:
        """Resolved speech-to-text base URL; empty means the whisper-voice container."""
        return (self.WHISPER_STT_URL.strip() or "http://whisper-voice:9000").rstrip("/")

    @property
    def whisper_tts_url(self) -> str:
        """Resolved TTS base URL, falling back to the STT URL (both live in whisper-voice)."""
        return (self.WHISPER_TTS_URL.strip() or self.whisper_stt_url).rstrip("/")

    @property
    def migration_database_url(self) -> str:
        """Privileged database URL used exclusively for Alembic schema migrations."""
        return self.MIGRATION_DATABASE_URL.strip() or self.DATABASE_URL

    @property
    def app_database_url(self) -> str:
        """Runtime application database URL using the non-superuser `rag_app` LOGIN role."""
        if self.APP_DATABASE_URL.strip():
            return self.APP_DATABASE_URL.strip()
        base_url = make_url(self.DATABASE_URL)
        app_url = base_url.set(
            username=self.APP_DB_USER,
            password=self.APP_DB_PASSWORD,
        )
        return app_url.render_as_string(hide_password=False)

    @property
    def firebase_private_key_pem(self) -> str:
        """Return FIREBASE_PRIVATE_KEY with literal '\\n' escapes converted to newlines."""
        raw = (self.FIREBASE_PRIVATE_KEY or "").strip()
        if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in ('"', "'"):
            raw = raw[1:-1]
        return raw.replace("\\n", "\n")

    @property
    def firebase_admin_configured(self) -> bool:
        """True when all required Firebase Admin credentials are present."""
        return bool(
            (self.FIREBASE_PROJECT_ID or "").strip()
            and (self.FIREBASE_CLIENT_EMAIL or "").strip()
            and self.firebase_private_key_pem.strip()
        )

    def validate_security_settings(self) -> None:
        """Fail closed if required secrets or database credentials are missing or insecure."""
        secret = (self.SECRET_KEY or "").strip()
        if not secret:
            raise ValueError("SECRET_KEY must not be empty.")

        pem = self.firebase_private_key_pem
        if pem and ("-----BEGIN " not in pem or "-----END " not in pem):
            raise ValueError(
                "FIREBASE_PRIVATE_KEY must be a valid PEM private key "
                "(use literal '\\n' escapes for single-line .env values)."
            )

        env_normalized = (self.ENV or "").lower().strip()
        if env_normalized not in LOCAL_DEV_ENVIRONMENTS:

            if secret in INSECURE_SECRET_KEYS or len(secret) < MIN_SECRET_KEY_LENGTH:
                raise ValueError(
                    "Invalid SECRET_KEY for non-development environment: must be at least "
                    f"{MIN_SECRET_KEY_LENGTH} characters and must not use a known default key."
                )

            app_url = make_url(self.app_database_url)
            if (app_url.username or "").lower() in ("", "postgres"):
                raise ValueError(
                    "Invalid APP_DATABASE_URL for non-development environment: runtime "
                    "connections must use a non-superuser role (not 'postgres')."
                )
            if (app_url.password or "") in ("", "postgres", DEFAULT_DEV_APP_DB_PASSWORD):
                raise ValueError(
                    "Invalid APP_DATABASE_URL password for non-development environment: "
                    "must not use an empty or default development password."
                )
            if not self.firebase_admin_configured:
                raise ValueError(
                    "FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY "
                    "are required outside development."
                )
            if not self.PII_ENCRYPTION_KEY.strip() or not self.PII_INDEX_KEY.strip():
                raise ValueError(
                    "PII_ENCRYPTION_KEY and PII_INDEX_KEY must be set outside development "
                    "(base64-encoded 32 random bytes each)."
                )

    def model_post_init(self, __context: Any) -> None:
        self.validate_security_settings()


settings = Settings()
