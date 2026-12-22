import { ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES } from './config';

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.jfif', '.webp'];
export const CHAT_ATTACHMENT_ACCEPT = [...ALLOWED_EXTENSIONS, ...IMAGE_EXTENSIONS].join(',');

function extension(name: string): string {
  return name.slice(name.lastIndexOf('.')).toLowerCase();
}

/** The document API accepts PDFs, DOCX and TXT. Place images on a PDF page for OCR. */
export async function prepareChatAttachment(file: File): Promise<File> {
  const suffix = extension(file.name);
  if (![...ALLOWED_EXTENSIONS, ...IMAGE_EXTENSIONS].includes(suffix)) {
    throw new Error('Choose a PDF, DOCX, TXT, PNG, JPEG or WebP file.');
  }
  if (!file.size) throw new Error('The file is empty.');
  if (file.size > MAX_UPLOAD_BYTES) throw new Error('The file exceeds the 25 MB limit.');
  if (!IMAGE_EXTENSIONS.includes(suffix)) return file;

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The image could not be opened.'));
      image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('The image has no visible content.');
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image conversion is unavailable in this browser.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    const jpeg = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('The image could not be converted.')), 'image/jpeg', 0.95);
    });
    const pdf = imagePdf(new Uint8Array(await jpeg.arrayBuffer()), canvas.width, canvas.height);
    if (pdf.size > MAX_UPLOAD_BYTES) throw new Error('The converted PDF exceeds the 25 MB limit.');
    return new File([pdf], `${file.name.slice(0, file.name.lastIndexOf('.'))}.pdf`, { type: 'application/pdf' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function imagePdf(jpeg: Uint8Array, width: number, height: number): Blob {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const offsets = [0];
  let length = 0;
  function write(value: string) {
    const bytes = encoder.encode(value);
    parts.push(bytes);
    length += bytes.length;
  }
  function object(id: number, body: string) {
    offsets.push(length);
    write(`${id} 0 obj\n${body}\nendobj\n`);
  }
  const scale = Math.min(1, 720 / Math.max(width, height));
  const pageWidth = Math.max(1, Math.round(width * scale));
  const pageHeight = Math.max(1, Math.round(height * scale));
  const drawing = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`;
  write('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets.push(length);
  write(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
  parts.push(jpeg.buffer as ArrayBuffer);
  length += jpeg.length;
  write('\nendstream\nendobj\n');
  object(5, `<< /Length ${encoder.encode(drawing).length} >>\nstream\n${drawing}endstream`);
  const xref = length;
  write('xref\n0 6\n0000000000 65535 f \n');
  for (const offset of offsets.slice(1)) write(`${String(offset).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
