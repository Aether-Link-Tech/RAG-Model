import { FileText, Image } from 'lucide-react';
import { fileKind } from '../utils/format';

// Coloured file tile: red PDF, blue DOCX, grey TXT, amber image
export default function FileIcon({ filename, size = 'md' }: { filename: string; size?: 'md' | 'lg' }) {
  const kind = fileKind(filename);
  return (
    <span className={`file-icon file-icon--${kind} file-icon--${size}`} aria-hidden="true">
      {kind === 'img' ? <Image size={size === 'lg' ? 26 : 19} /> : <FileText size={size === 'lg' ? 26 : 19} />}
      <small>{kind === 'file' ? '' : kind}</small>
    </span>
  );
}
