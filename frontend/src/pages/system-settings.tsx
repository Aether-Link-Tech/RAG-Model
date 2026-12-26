// /admin/settings — Admin System Settings page for configuring retrieval search strategy and tuning thresholds.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  Cpu,
  Hash,
  Layers,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { GlassToolbar } from '../components/glass';
import { useToast } from '../components/Toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import {
  getSearchSettings,
  resetSearchSettings,
  updateSearchSettings,
} from '../services/adminService';
import { getErrorMessage } from '../services/api';
import { formatDate } from '../utils/format';
import type { RetrievalSearchMode, SearchSettings } from '../types';

interface SearchStrategyOption {
  id: RetrievalSearchMode;
  title: string;
  description: string;
  icon: typeof Sparkles;
}

const SEARCH_STRATEGIES: readonly SearchStrategyOption[] = [
  {
    id: 'semantic',
    title: 'Semantic (Cosine Similarity)',
    description:
      'Pure dense vector cosine similarity over embeddings. Best for conceptual meaning, literature, and cross-language queries.',
    icon: Sparkles,
  },
  {
    id: 'hybrid',
    title: 'Hybrid (Cosine Similarity + Keyword RRF)',
    description:
      'Combines semantic cosine similarity with BM25 keyword matching using Reciprocal Rank Fusion for both meaning and exact terms.',
    icon: Layers,
  },
  {
    id: 'keyword',
    title: 'Keyword (BM25)',
    description:
      'Fast lexical matching for exact phrases, IDs, and literal terms without embedding lookup.',
    icon: Hash,
  },
];

function formatThreshold(value: number): string {
  const pct = Math.round(value * 100);
  return `${pct}% / ${value.toFixed(2)}`;
}

export default function SystemSettingsPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const toast = useToast();

  const [settings, setSettings] = useState<SearchSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Editable draft form state
  const [searchMode, setSearchMode] = useState<RetrievalSearchMode>('hybrid');
  const [minSimilarity, setMinSimilarity] = useState<number>(0.5);
  const [minKeywordRelevance, setMinKeywordRelevance] = useState<number>(0.15);
  const [defaultTopK, setDefaultTopK] = useState<number>(5);

  const hydrateDraft = useCallback((data: SearchSettings) => {
    setSettings(data);
    setSearchMode(data.search_mode);
    setMinSimilarity(data.min_similarity);
    setMinKeywordRelevance(data.min_keyword_relevance);
    setDefaultTopK(data.default_top_k);
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getSearchSettings();
      hydrateDraft(data);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load system search settings.'));
    } finally {
      setLoading(false);
    }
  }, [hydrateDraft]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const isDirty = useMemo(() => {
    if (!settings) return false;
    return (
      searchMode !== settings.search_mode ||
      Math.abs(minSimilarity - settings.min_similarity) > 1e-6 ||
      Math.abs(minKeywordRelevance - settings.min_keyword_relevance) > 1e-6 ||
      defaultTopK !== settings.default_top_k
    );
  }, [settings, searchMode, minSimilarity, minKeywordRelevance, defaultTopK]);

  const busy = loading || saving || resetting;

  async function handleSave() {
    if (!settings || !isDirty) return;
    const clampedTopK = Math.max(1, Math.min(settings.max_top_k, Math.round(defaultTopK || 1)));
    setSaving(true);
    setError('');
    try {
      const updated = await updateSearchSettings({
        search_mode: searchMode,
        min_similarity: Number(minSimilarity.toFixed(2)),
        min_keyword_relevance: Number(minKeywordRelevance.toFixed(2)),
        default_top_k: clampedTopK,
      });
      hydrateDraft(updated);
      toast.success('Settings saved', 'Search strategy and retrieval thresholds have been updated.');
    } catch (err) {
      const msg = getErrorMessage(err, 'Could not save search settings.');
      setError(msg);
      toast.error('Save failed', msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    setResetting(true);
    setError('');
    try {
      const reset = await resetSearchSettings();
      hydrateDraft(reset);
      toast.success('Defaults restored', 'Search settings were reset to environment defaults.');
    } catch (err) {
      const msg = getErrorMessage(err, 'Could not reset search settings.');
      setError(msg);
      toast.error('Reset failed', msg);
    } finally {
      setResetting(false);
    }
  }

  function handleTopKChange(raw: string) {
    if (raw === '') {
      setDefaultTopK(1);
      return;
    }
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;
    const maxTopK = settings?.max_top_k ?? 50;
    setDefaultTopK(Math.max(1, Math.min(maxTopK, parsed)));
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <GlassToolbar
        className="top-0 rounded-none border-x-0 border-t-0 bg-card/95 px-4 shadow-none sm:px-6 lg:px-8"
        left={
          <>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8 rounded-lg"
              aria-label="Toggle sidebar"
              onClick={() => outlet?.toggleSidebar()}
            >
              <PanelLeft className="size-4" aria-hidden="true" />
            </Button>
            <div className="flex min-w-0 items-center gap-2.5">
              <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
                System Settings
              </h1>
              {isDirty && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--warn)]">
                  <span className="size-1.5 rounded-full bg-[var(--warn)]" aria-hidden="true" />
                  Unsaved changes
                </span>
              )}
            </div>
          </>
        }
        right={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg"
              onClick={() => void loadSettings()}
              disabled={busy}
            >
              <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button
              type="button"
              size="sm"
              className="rounded-lg"
              onClick={() => void handleSave()}
              disabled={!isDirty || busy}
            >
              <Save className="size-3.5" aria-hidden="true" />
              <span>{saving ? 'Saving…' : 'Save changes'}</span>
            </Button>
          </>
        }
      />

      <div className="mx-auto w-full max-w-4xl space-y-5 px-5 py-5 sm:px-8">
        <p className="text-sm text-muted-foreground fade-up">
          Configure the default retrieval search strategy and relevance thresholds applied across chat and document search.
        </p>

        {error && (
          <div
            className="flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
            role="alert"
          >
            <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {loading && !settings ? (
          <div className="space-y-4" aria-busy="true">
            <ContentSkeleton className="h-48 w-full rounded-xl" />
            <ContentSkeleton className="h-56 w-full rounded-xl" />
            <ContentSkeleton className="h-24 w-full rounded-xl" />
          </div>
        ) : (
          <>
            {/* Search Strategy Card */}
            <section
              className="panel card-in space-y-4 rounded-xl border border-border bg-card p-5"
              aria-labelledby="search-strategy-heading"
            >
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden="true" />
                <div>
                  <h2 id="search-strategy-heading" className="text-sm font-semibold text-foreground">
                    Search Strategy
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Select how incoming queries retrieve relevant chunks from ChromaDB.
                  </p>
                </div>
              </div>

              <div
                role="radiogroup"
                aria-labelledby="search-strategy-heading"
                className="grid gap-3 md:grid-cols-3"
              >
                {SEARCH_STRATEGIES.map((strategy) => {
                  const Icon = strategy.icon;
                  const selected = searchMode === strategy.id;
                  return (
                    <label
                      key={strategy.id}
                      className={`group relative flex cursor-pointer flex-col gap-2.5 rounded-xl border p-4 transition-colors ${
                        selected
                          ? 'border-primary bg-primary/[0.04] ring-1 ring-primary/30'
                          : 'border-border bg-background/40 hover:border-foreground/25 hover:bg-muted/30'
                      }`}
                    >
                      <input
                        type="radio"
                        name="search_mode"
                        value={strategy.id}
                        checked={selected}
                        onChange={() => setSearchMode(strategy.id)}
                        disabled={saving || resetting}
                        className="sr-only"
                      />
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`inline-flex size-8 items-center justify-center rounded-lg border ${
                            selected
                              ? 'border-primary/30 bg-primary/10 text-primary'
                              : 'border-border bg-muted/50 text-muted-foreground'
                          }`}
                          aria-hidden="true"
                        >
                          <Icon className="size-4" />
                        </span>
                        {selected && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--success-border)] bg-[var(--success-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--success)]">
                            <Check className="size-3" aria-hidden="true" />
                            Active
                          </span>
                        )}
                      </div>
                      <div className="space-y-1">
                        <div className="text-sm font-semibold leading-snug text-foreground">
                          {strategy.title}
                        </div>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {strategy.description}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </section>

            {/* Retrieval Tuning Card */}
            <section
              className="panel card-in space-y-5 rounded-xl border border-border bg-card p-5"
              aria-labelledby="retrieval-tuning-heading"
            >
              <div>
                <h2 id="retrieval-tuning-heading" className="text-sm font-semibold text-foreground">
                  Retrieval Tuning
                </h2>
                <p className="text-xs text-muted-foreground">
                  Fine-tune minimum similarity cutoffs and default result counts for retrieved chunks.
                </p>
              </div>

              <div className="space-y-5">
                {/* Min Cosine Similarity */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label
                      htmlFor="min-cosine-similarity"
                      className="text-sm font-medium text-foreground"
                    >
                      Min Cosine Similarity
                    </label>
                    <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs font-medium text-foreground tabular-nums">
                      {formatThreshold(minSimilarity)}
                    </span>
                  </div>
                  <input
                    id="min-cosine-similarity"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={minSimilarity}
                    onChange={(e) => setMinSimilarity(Number.parseFloat(e.target.value))}
                    disabled={saving || resetting}
                    className="h-2 w-full cursor-pointer accent-primary"
                  />
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                    <span>0% (Broad)</span>
                    <span>100% (Strict)</span>
                  </div>
                  {searchMode === 'keyword' && (
                    <p className="text-xs text-[var(--warn)]">
                      Note: Cosine similarity threshold is not used in keyword-only (BM25) mode.
                    </p>
                  )}
                </div>

                {/* Min Keyword Relevance */}
                <div className="space-y-2 border-t border-border pt-4">
                  <div className="flex items-center justify-between gap-3">
                    <label
                      htmlFor="min-keyword-relevance"
                      className="text-sm font-medium text-foreground"
                    >
                      Min Keyword Relevance
                    </label>
                    <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs font-medium text-foreground tabular-nums">
                      {formatThreshold(minKeywordRelevance)}
                    </span>
                  </div>
                  <input
                    id="min-keyword-relevance"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={minKeywordRelevance}
                    onChange={(e) => setMinKeywordRelevance(Number.parseFloat(e.target.value))}
                    disabled={saving || resetting}
                    className="h-2 w-full cursor-pointer accent-primary"
                  />
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                    <span>0% (Broad)</span>
                    <span>100% (Strict)</span>
                  </div>
                  {searchMode === 'semantic' && (
                    <p className="text-xs text-[var(--warn)]">
                      Note: Keyword relevance threshold is not used in pure cosine similarity mode.
                    </p>
                  )}
                </div>

                {/* Default Top-K Results */}
                <div className="flex flex-col justify-between gap-3 border-t border-border pt-4 sm:flex-row sm:items-center">
                  <div className="space-y-0.5">
                    <label
                      htmlFor="default-top-k"
                      className="text-sm font-medium text-foreground"
                    >
                      Default Top-K Results
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Number of chunks returned by default (1 to {settings?.max_top_k ?? 50}).
                    </p>
                  </div>
                  <Input
                    id="default-top-k"
                    type="number"
                    min={1}
                    max={settings?.max_top_k ?? 50}
                    value={defaultTopK}
                    onChange={(e) => handleTopKChange(e.target.value)}
                    disabled={saving || resetting}
                    className="w-28 tabular-nums"
                  />
                </div>
              </div>
            </section>

            {/* Active Vector Engine Read-Only Info Strip */}
            {settings && (
              <section
                className="rounded-xl border border-border bg-card"
                aria-label="Active Vector Engine"
              >
                <div className="flex items-center gap-2 border-b border-border px-5 py-3">
                  <Cpu className="size-4 text-muted-foreground" aria-hidden="true" />
                  <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    Active Vector Engine
                  </h2>
                </div>
                <div className="grid grid-cols-2 divide-y divide-border md:grid-cols-4 md:divide-x md:divide-y-0">
                  <div className="flex flex-col justify-center gap-1 px-5 py-3.5">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      Embedding Model
                    </span>
                    <strong className="truncate text-sm font-semibold text-foreground" title={settings.embedding_model}>
                      {settings.embedding_model}
                    </strong>
                  </div>
                  <div className="flex flex-col justify-center gap-1 border-l border-border px-5 py-3.5 md:border-l-0">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      Version
                    </span>
                    <strong className="truncate font-mono text-sm font-semibold text-foreground">
                      {settings.embedding_model_version}
                    </strong>
                  </div>
                  <div className="flex flex-col justify-center gap-1 px-5 py-3.5">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      Distance Metric
                    </span>
                    <strong className="truncate font-mono text-sm font-semibold text-foreground">
                      {settings.distance_metric}
                    </strong>
                  </div>
                  <div className="flex flex-col justify-center gap-1 border-l border-border px-5 py-3.5 md:border-l-0">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      Last Updated
                    </span>
                    {settings.is_default || !settings.updated_at ? (
                      <strong className="text-sm font-medium text-muted-foreground">
                        Using environment defaults
                      </strong>
                    ) : (
                      <div className="min-w-0">
                        <strong className="block truncate text-sm font-semibold text-foreground">
                          {formatDate(settings.updated_at)}
                        </strong>
                        {settings.updated_by && (
                          <span className="block truncate text-xs text-muted-foreground" title={settings.updated_by}>
                            {settings.updated_by}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Footer Action Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-5 py-3.5">
              <p className="text-xs text-muted-foreground">
                {isDirty
                  ? 'You have unsaved changes. Save to apply them across all queries.'
                  : 'All search settings are up to date.'}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-lg"
                onClick={() => void handleReset()}
                disabled={busy}
              >
                <RotateCcw className={resetting ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden="true" />
                <span>{resetting ? 'Resetting…' : 'Reset to defaults'}</span>
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
