import { useState } from 'react';
import { DropdownMenu } from 'radix-ui';
import {
  Check,
  ChevronRight,
  Download,
  Eye,
  FileText,
  FolderInput,
  Globe,
  Image,
  Info,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Replace,
  SquareCheck,
  Trash2,
} from 'lucide-react';
import { StatusBadge, VisibilityBadge } from './Badges';
import { Checkbox } from './ui/checkbox';
import { isViewableDocument } from '../services/documentService';
import { extensionOf, fileKind, formatBytes, relativeTime } from '../utils/format';
import type { DrawerAction } from './DocumentDrawer';
import type { Collection, Document } from '../types';

export interface DocumentCardProps {
  doc: Document;
  collections: Collection[];
  canDelete: boolean;
  checked: boolean;
  /** Something is selected: show every checkbox. */
  selecting: boolean;
  retrying: boolean;
  onCheck: (checked: boolean) => void;
  /** Open the details panel, and there start renaming, replacing or publishing. */
  onOpen: (action?: DrawerAction) => void;
  onView: () => void;
  onAsk: () => void;
  onDownload: () => void;
  onMove: (collectionId: string | null) => void;
  onRetry: () => void;
  onDelete: () => void;
}

/** One document as a card (or as a row in the list view), with every action in its "..." menu. */
export default function DocumentCard({
  doc,
  collections,
  canDelete,
  checked,
  selecting,
  retrying,
  onCheck,
  onOpen,
  onView,
  onAsk,
  onDownload,
  onMove,
  onRetry,
  onDelete,
}: DocumentCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const owner = doc.is_owner;
  const kind = fileKind(doc.filename);
  const FileGlyph = kind === 'img' ? Image : FileText;
  const collection = collections.find((c) => c.id === doc.collection_id);
  const canRetry = owner && doc.status === 'failed';
  const problem = owner && (doc.status === 'failed' || doc.status === 'rejected') ? doc.error_message : null;
  const details = [
    extensionOf(doc.filename).slice(1).toUpperCase() || 'FILE',
    formatBytes(doc.file_size),
    collection?.name ?? relativeTime(doc.created_at),
  ].join(' · ');

  return (
    <li
      className={`doc-card${checked ? ' is-checked' : ''}${menuOpen ? ' is-menu-open' : ''}${selecting ? ' is-selecting' : ''}`}
    >
      <button type="button" className="doc-card__open" data-testid="doc-row" onClick={() => onOpen()}>
        <span className={`doc-card__icon doc-card__icon--${kind}`} aria-hidden="true">
          <FileGlyph size={21} />
        </span>
        <span className="doc-card__text">
          <strong title={doc.filename}>{doc.filename}</strong>
          <small>{details}</small>
        </span>
        <span className="doc-card__badges">
          <StatusBadge status={doc.status} />
          <VisibilityBadge visibility={doc.visibility} isOwner={owner} />
        </span>
        {problem && (
          <span className="doc-card__error" data-testid="doc-error" title={problem}>
            {problem}
          </span>
        )}
      </button>

      <div className="doc-card__tools">
        {canDelete && (
          <Checkbox
            className="doc-card__check"
            checked={checked}
            onCheckedChange={(value) => onCheck(value === true)}
            aria-label={`Select ${doc.filename}`}
          />
        )}
        {canRetry && (
          <button
            type="button"
            className="doc-card__btn"
            aria-label={`Retry processing ${doc.filename}`}
            title="Try again"
            disabled={retrying}
            onClick={onRetry}
          >
            <RefreshCw size={15} className={retrying ? 'animate-spin' : undefined} aria-hidden="true" />
          </button>
        )}
        <DropdownMenu.Root modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="doc-card__btn" aria-label={`Options for ${doc.filename}`}>
              <MoreHorizontal size={17} aria-hidden="true" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="chat-menu chat-menu--icons" align="end" sideOffset={6} collisionPadding={10}>
              {owner && isViewableDocument(doc) && (
                <DropdownMenu.Item className="chat-menu__item" onSelect={onView}>
                  <Eye size={15} aria-hidden="true" />
                  <span>View document</span>
                </DropdownMenu.Item>
              )}
              {doc.status === 'indexed' && (
                <DropdownMenu.Item className="chat-menu__item" onSelect={onAsk}>
                  <MessageSquarePlus size={15} aria-hidden="true" />
                  <span>Ask in chat</span>
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className="chat-menu__item" onSelect={() => onOpen()}>
                <Info size={15} aria-hidden="true" />
                <span>Details</span>
              </DropdownMenu.Item>
              {owner && (
                <>
                  <DropdownMenu.Item className="chat-menu__item" onSelect={onDownload}>
                    <Download size={15} aria-hidden="true" />
                    <span>Download</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="chat-menu__line" />
                  <DropdownMenu.Item className="chat-menu__item" onSelect={() => onOpen('rename')}>
                    <Pencil size={15} aria-hidden="true" />
                    <span>Rename</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="chat-menu__item" onSelect={() => onOpen('replace')}>
                    <Replace size={15} aria-hidden="true" />
                    <span>Replace file</span>
                  </DropdownMenu.Item>
                  {collections.length > 0 && (
                    <DropdownMenu.Sub>
                      <DropdownMenu.SubTrigger className="chat-menu__item">
                        <FolderInput size={15} aria-hidden="true" />
                        <span>Move to</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent className="chat-menu" sideOffset={6} collisionPadding={10}>
                          {[{ id: null, name: 'Uncategorized' }, ...collections].map((c) => (
                            <DropdownMenu.Item
                              key={c.id ?? 'none'}
                              className="chat-menu__item"
                              onSelect={() => onMove(c.id)}
                            >
                              <span className="chat-menu__name">{c.name}</span>
                              {(doc.collection_id ?? null) === c.id && <Check size={14} aria-label="Current collection" />}
                            </DropdownMenu.Item>
                          ))}
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  )}
                  {doc.visibility === 'private' && doc.status === 'indexed' && (
                    <DropdownMenu.Item className="chat-menu__item" onSelect={() => onOpen('publish')}>
                      <Globe size={15} aria-hidden="true" />
                      <span>Publish to everyone</span>
                    </DropdownMenu.Item>
                  )}
                </>
              )}
              {canDelete && (
                <>
                  <DropdownMenu.Separator className="chat-menu__line" />
                  <DropdownMenu.Item className="chat-menu__item" onSelect={() => onCheck(!checked)}>
                    <SquareCheck size={15} aria-hidden="true" />
                    <span>{checked ? 'Unselect' : 'Select'}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="chat-menu__item chat-menu__item--danger" onSelect={onDelete}>
                    <Trash2 size={15} aria-hidden="true" />
                    <span>Delete</span>
                  </DropdownMenu.Item>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </li>
  );
}
