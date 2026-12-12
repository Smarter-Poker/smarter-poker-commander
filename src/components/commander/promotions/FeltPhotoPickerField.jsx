/**
 * Optional Felt Photo Proof Upload / HTTPS URL Field.
 * Validates client-side data:image/* size (<= 300 KB) or HTTPS URL and shows
 * a live thumbnail preview with one-tap removal.
 */
import { useRef, useState } from 'react';
import { Camera, Trash2, Upload } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';

const MAX_BYTES = 300 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];

export default function FeltPhotoPickerField({
  value = '',
  onChange,
  disabled = false,
  label = 'Felt Photo Proof (Optional)',
}) {
  const inputRef = useRef(null);
  const [localError, setLocalError] = useState('');

  const handleFileChange = (e) => {
    setLocalError('');
    const file = e.target.files?.[0];
    if (!file) return;
    if (!ALLOWED_TYPES.includes(String(file.type || '').toLowerCase())) {
      setLocalError('Photo Must Be PNG, JPEG, WebP, Or GIF');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_BYTES) {
      setLocalError('Photo Exceeds The 300 KB Maximum Size');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (result.startsWith('data:image/')) {
        onChange?.(result);
      } else {
        setLocalError('Could Not Read Image File');
      }
    };
    reader.onerror = () => {
      setLocalError('Could Not Read Image File');
    };
    reader.readAsDataURL(file);
  };

  return (
    <SatinPanel depth="inset" className="p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-semibold text-[#BDD0E2] flex items-center gap-1.5">
          <Camera className="w-4 h-4 text-[#22D3EE]" aria-hidden="true" />
          {label}
        </span>
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={handleFileChange}
            disabled={disabled}
            className="hidden"
            data-testid="felt-photo-file-input"
          />
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            Upload Photo
          </SatinButton>
          {value && (
            <SatinButton
              variant="danger"
              size="sm"
              disabled={disabled}
              onClick={() => {
                setLocalError('');
                if (inputRef.current) inputRef.current.value = '';
                onChange?.('');
              }}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              Remove
            </SatinButton>
          )}
        </div>
      </div>

      <input
        type="url"
        value={value && value.startsWith('data:image/') ? '' : value}
        onChange={(e) => {
          setLocalError('');
          onChange?.(e.target.value);
        }}
        disabled={disabled}
        placeholder="Or Paste HTTPS Photo URL (Max 300 KB Upload)"
        aria-label="Felt Photo URL"
        className="cmd-input w-full text-xs min-h-[44px]"
      />

      {localError && (
        <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">
          {localError}
        </p>
      )}

      {value && (
        <div className="flex items-center gap-3 pt-1">
          <img
            src={value}
            alt="Felt Photo Proof Thumbnail"
            data-testid="felt-photo-field-preview"
            className="w-16 h-12 object-cover rounded-lg border border-[#445E77]"
          />
          <span className="text-xs text-[#86DAFF] font-medium">
            Photo Proof Attached
          </span>
        </div>
      )}
    </SatinPanel>
  );
}
