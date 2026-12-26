import { useEffect, useRef, useState } from "react";
import { FileText, FolderOpen, RefreshCw, Upload } from "lucide-react";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { fetchDocuments, uploadLocalFile, type RagCollection, type RagDocument } from "../lib/rag-api";

interface CollectionsPanelProps {
  isSignedIn: boolean;
  collections: RagCollection[];
  selectedCollectionId: string;
  onSelectCollection: (id: string) => void;
  onRefreshCollections: () => Promise<void>;
}

export function CollectionsPanel({
  isSignedIn,
  collections,
  selectedCollectionId,
  onSelectCollection,
  onRefreshCollections,
}: CollectionsPanelProps) {
  const [docs, setDocs] = useState<RagDocument[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [uploadStatus, setUploadStatus] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function loadDocs() {
    if (!isSignedIn) return;
    setLoadingDocs(true);
    try {
      const list = await fetchDocuments(selectedCollectionId || undefined);
      setDocs(list);
    } catch (err) {
      setUploadStatus(err instanceof Error ? err.message : "Failed to load files");
    } finally {
      setLoadingDocs(false);
    }
  }

  useEffect(() => {
    loadDocs();
  }, [isSignedIn, selectedCollectionId]);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadStatus(`Uploading ${file.name}...`);
    try {
      const res = await uploadLocalFile(file, visibility, selectedCollectionId || undefined);
      setUploadStatus(`${file.name}: ${res}`);
      await Promise.all([loadDocs(), onRefreshCollections()]);
    } catch (err) {
      setUploadStatus(err instanceof Error ? err.message : "Upload failed");
    } finally {
      e.target.value = "";
    }
  }

  if (!isSignedIn) {
    return (
      <div className="p-4 text-center text-xs text-muted-foreground">
        Sign in to AetherLink above to browse collections and upload files.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {collections.length} Collection{collections.length === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-1.5">
          <select
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as "private" | "public")}
            className="h-7 rounded-md border border-border bg-background px-1.5 text-[11px]"
            title="Upload visibility"
          >
            <option value="private">Private</option>
            <option value="public">Public</option>
          </select>
          <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileChange} />
          <Button size="sm" className="h-7 px-2 text-xs" onClick={() => fileInputRef.current?.click()}>
            <Upload className="mr-1 h-3 w-3" />
            Upload
          </Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={loadDocs} title="Refresh files">
            <RefreshCw className={`h-3.5 w-3.5 ${loadingDocs ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {uploadStatus && <p className="text-xs text-muted-foreground">{uploadStatus}</p>}

      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant={selectedCollectionId === "" ? "default" : "outline"}
          className="h-6 px-2 text-[11px]"
          onClick={() => onSelectCollection("")}
        >
          All Files
        </Button>
        {collections.map((c) => (
          <Button
            key={c.id}
            size="sm"
            variant={selectedCollectionId === c.id ? "default" : "outline"}
            className="h-6 px-2 text-[11px]"
            onClick={() => onSelectCollection(c.id)}
          >
            <FolderOpen className="mr-1 h-3 w-3" />
            {c.name}
            {typeof c.document_count === "number" ? ` (${c.document_count})` : ""}
          </Button>
        ))}
      </div>

      <Card className="p-2.5 space-y-1.5">
        {docs.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2 text-center">No files in this view.</p>
        ) : (
          docs.map((doc) => (
            <div key={doc.id} className="flex items-center justify-between gap-2 text-xs py-0.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate" title={doc.error_message || doc.filename}>
                  {doc.filename}
                </span>
              </div>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  doc.status === "indexed"
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : doc.status === "failed"
                      ? "bg-destructive/15 text-destructive"
                      : "bg-secondary text-secondary-foreground"
                }`}
                title={doc.error_message || doc.status}
              >
                {doc.status}
              </span>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}
