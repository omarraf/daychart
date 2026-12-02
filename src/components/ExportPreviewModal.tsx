import { useEffect, useRef, useState } from 'react';
import AppDialog from './AppDialog';
import type { TimeBlock } from '../types/schedule';
import { renderShareImage, type ShareFormat, type ShareImage } from '../utils/shareImage';
import { useAppearance } from '../theme/appearance';

interface ExportPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  timeBlocks: TimeBlock[];
  scheduleName: string;
}

const FORMATS: { id: ShareFormat; label: string; hint: string }[] = [
  { id: 'square', label: 'Square', hint: 'Posts' },
  { id: 'story', label: 'Story', hint: 'Stories' },
];

function loadFormat(): ShareFormat {
  try {
    return localStorage.getItem('shareFormat') === 'story' ? 'story' : 'square';
  } catch {
    return 'square';
  }
}

const canCopyImage = typeof window !== 'undefined' && 'ClipboardItem' in window && !!navigator.clipboard?.write;

/** Share your day: pick Square or Story, then download, copy or share the image */
export default function ExportPreviewModal({ isOpen, onClose, timeBlocks, scheduleName }: ExportPreviewModalProps) {
  const { palette, sketch } = useAppearance();
  const [format, setFormat] = useState<ShareFormat>(loadFormat);
  const [images, setImages] = useState<Partial<Record<ShareFormat, ShareImage>>>({});
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const imagesRef = useRef(images);
  imagesRef.current = images;

  // Images are made per open and per format; drop them when the popup closes
  useEffect(() => {
    if (isOpen) return;
    Object.values(imagesRef.current).forEach((image) => image && URL.revokeObjectURL(image.url));
    setImages({});
    setError('');
    setStatus('');
  }, [isOpen]);

  // Appearance changes make old images stale
  useEffect(() => {
    Object.values(imagesRef.current).forEach((image) => image && URL.revokeObjectURL(image.url));
    setImages({});
  }, [palette, sketch]);

  const image = images[format];

  useEffect(() => {
    if (!isOpen || image) return;
    let cancelled = false;
    setError('');
    renderShareImage({ blocks: timeBlocks, scheduleName, format, palette })
      .then((result) => {
        if (cancelled) URL.revokeObjectURL(result.url);
        else setImages((previous) => ({ ...previous, [format]: result }));
      })
      .catch(() => !cancelled && setError("Couldn't make the image. Try again."));
    return () => {
      cancelled = true;
    };
  }, [isOpen, image, format, timeBlocks, scheduleName, palette]);

  const flash = (text: string) => {
    setStatus(text);
    window.setTimeout(() => setStatus(''), 2000);
  };

  const pickFormat = (next: ShareFormat) => {
    setFormat(next);
    setStatus('');
    try {
      localStorage.setItem('shareFormat', next);
    } catch {
      // Storage unavailable
    }
  };

  const download = () => {
    if (!image) return;
    const link = document.createElement('a');
    link.href = image.url;
    link.download = image.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const copy = async () => {
    if (!image) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': image.blob })]);
      flash('Copied');
    } catch {
      flash("Couldn't copy");
    }
  };

  const file = image ? new File([image.blob], image.filename, { type: 'image/png' }) : null;
  const canShare = !!file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

  const share = async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: scheduleName || 'My day' });
    } catch {
      // Cancelled by the user
    }
  };

  const secondaryClass =
    'inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium shadow-none disabled:opacity-50';

  return (
    <AppDialog isOpen={isOpen} onClose={onClose} title="Share your day">
      <div className="space-y-4">
        <div role="radiogroup" aria-label="Image size" className="inline-flex rounded-lg border p-0.5" style={{ borderColor: 'var(--border)' }}>
          {FORMATS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={format === option.id}
              onClick={() => pickFormat(option.id)}
              className="rounded-md border-none px-3 py-1 text-sm font-medium shadow-none"
              style={{
                background: format === option.id ? 'rgba(37,99,235,0.1)' : 'transparent',
                color: format === option.id ? '#2563eb' : 'var(--text-muted)',
              }}
            >
              {option.label} <span className="font-normal opacity-70">· {option.hint}</span>
            </button>
          ))}
        </div>

        <div className="flex justify-center rounded-xl p-3" style={{ background: 'var(--page-bg)' }}>
          {image ? (
            <img
              src={image.url}
              alt={`${scheduleName || 'Schedule'} as an image`}
              className="block h-auto w-auto max-w-full rounded-lg shadow-md"
              style={{ maxHeight: '52vh' }}
            />
          ) : (
            <div
              className="flex items-center justify-center rounded-lg animate-pulse"
              style={{
                background: 'var(--surface)',
                height: 'min(52vh, 420px)',
                aspectRatio: format === 'story' ? '9 / 16' : '1 / 1',
                maxWidth: '100%',
                color: 'var(--text-muted)',
              }}
            >
              <span className="text-sm">{error || 'Making your image…'}</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={download}
            disabled={!image}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border-none bg-blue-600 px-4 text-sm font-semibold text-white shadow-none hover:bg-blue-700 disabled:opacity-50"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            Download
          </button>
          {canCopyImage && (
            <button type="button" onClick={copy} disabled={!image} className={secondaryClass} style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
              Copy image
            </button>
          )}
          {canShare && (
            <button type="button" onClick={share} className={secondaryClass} style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
              </svg>
              Share
            </button>
          )}
          {status && (
            <span className="text-sm font-medium" role="status" style={{ color: status === 'Copied' ? '#16a34a' : '#ef4444' }}>
              {status === 'Copied' ? '✓ Copied' : status}
            </span>
          )}
        </div>
      </div>
    </AppDialog>
  );
}
