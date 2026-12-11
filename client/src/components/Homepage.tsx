import React, { useRef, useState } from 'react';
import { FileText, Upload, ShieldCheck, AlertCircle, Loader2, Sparkles } from 'lucide-react';
import { uploadDocumentFile } from '../services/api';
import { useEditorStore } from '../store/useEditorStore';

export const Homepage: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const serverConfig = useEditorStore((s) => s.serverConfig);
  const initImageDocument = useEditorStore((s) => s.initImageDocument);
  const initPdfDocument = useEditorStore((s) => s.initPdfDocument);

  const handleFileSelection = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    setIsUploading(true);

    try {
      const response = await uploadDocumentFile(file);

      if (response.format === 'pdf') {
        initPdfDocument(
          {
            fileId: response.fileId,
            originalFilename: response.originalFilename,
            sanitizedFilename: response.sanitizedFilename,
            format: 'pdf',
            documentType: response.documentType || 'native',
            mimeType: response.mimeType,
            sizeBytes: response.sizeBytes,
            pageCount: response.pageCount,
            fileUrl: response.fileUrl,
            title: response.title,
            author: response.author,
          },
          response.pages || []
        );
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Failed to read uploaded image file.'));
          reader.readAsDataURL(file);
        });

        initImageDocument(
          {
            fileId: response.fileId,
            originalFilename: response.originalFilename,
            sanitizedFilename: response.sanitizedFilename,
            format: response.format,
            documentType: 'scanned',
            mimeType: response.mimeType,
            sizeBytes: response.sizeBytes,
            pageCount: 1,
            fileUrl: response.fileUrl,
          },
          response.width || 800,
          response.height || 600,
          dataUrl
        );
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload document.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileSelection(file);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      {/* Minimal Header with Brand Logo & Name */}
      <header className="w-full border-b border-slate-200/80 bg-white/80 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-sm">
              <FileText className="w-5 h-5" />
            </div>
            <span className="font-semibold text-lg tracking-tight text-slate-900">
              PhoText <span className="text-indigo-600">Studio</span>
            </span>
          </div>
          <span className="text-xs font-medium text-slate-600 bg-slate-100 px-3 py-1 rounded-full border border-slate-200">
            Dual-Engine Native PDF &amp; AI OCR Editor
          </span>
        </div>
      </header>

      {/* Center Upload Experience */}
      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-2xl w-full text-center space-y-8">
          <div className="space-y-3">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">
              Edit Text in Images &amp; PDFs
            </h1>
            <p className="text-base sm:text-lg text-slate-600 max-w-xl mx-auto leading-relaxed">
              Directly edit and delete real PDF text content while preserving selectable vector structure, or edit scanned documents and images using full-page OCR and AI background inpainting.
            </p>
          </div>

          {/* Large Drag-and-Drop Upload Area */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDragging(false);
            }}
            onDrop={handleDrop}
            onClick={() => !isUploading && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !isUploading) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            aria-label="Upload image or PDF file"
            className={`relative group rounded-2xl border-2 border-dashed p-10 sm:p-14 transition-all cursor-pointer select-none ${
              isDragging
                ? 'border-indigo-600 bg-indigo-50/70 scale-[1.01]'
                : 'border-slate-300 bg-white hover:border-indigo-500 hover:bg-slate-50/60 shadow-sm'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
              className="hidden"
              onChange={(e) => void handleFileSelection(e.target.files?.[0])}
            />

            <div className="flex flex-col items-center space-y-4">
              <div
                className={`w-16 h-16 rounded-2xl flex items-center justify-center transition-colors ${
                  isDragging
                    ? 'bg-indigo-600 text-white'
                    : 'bg-indigo-50 text-indigo-600 group-hover:bg-indigo-100'
                }`}
              >
                {isUploading ? (
                  <Loader2 className="w-8 h-8 animate-spin" />
                ) : (
                  <Upload className="w-8 h-8" />
                )}
              </div>

              <div className="space-y-1.5">
                <p className="text-base font-medium text-slate-900">
                  {isUploading
                    ? 'Inspecting document structure & fonts...'
                    : 'Drag and drop your PDF or image here'}
                </p>
                <p className="text-sm text-slate-500">
                  or click below to select a file from your device
                </p>
              </div>

              <button
                type="button"
                disabled={isUploading}
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-medium text-sm shadow-sm transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                {isUploading ? 'Analyzing...' : 'Browse Files'}
              </button>

              {/* Supported File Formats */}
              <div className="pt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500">
                <span className="font-medium text-slate-600">Supported formats:</span>
                {['PDF', 'JPG', 'JPEG', 'PNG', 'WEBP'].map((fmt) => (
                  <span
                    key={fmt}
                    className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 font-mono text-slate-700"
                  >
                    {fmt}
                  </span>
                ))}
                <span className="text-slate-400">•</span>
                <span>
                  Images up to {serverConfig?.limits.maxImageUploadMb ?? 20} MB / PDFs up to{' '}
                  {serverConfig?.limits.maxPdfUploadMb ?? 50} MB ({serverConfig?.limits.maxPdfPages ?? 100} pages)
                </span>
              </div>
            </div>
          </div>

          {uploadError && (
            <div
              role="alert"
              className="flex items-start gap-3 p-4 rounded-xl bg-red-50 border border-red-200 text-left text-sm text-red-700"
            >
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Upload Error</p>
                <p className="mt-0.5">{uploadError}</p>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Small Privacy Notice */}
      <footer className="py-5 px-6 border-t border-slate-200/70 bg-white/60">
        <div className="max-w-3xl mx-auto flex items-center justify-center gap-2 text-xs text-slate-500 text-center">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            Privacy Notice: Documents are processed in isolated temporary sessions, never stored in any database, and automatically deleted upon session expiry.
          </span>
        </div>
      </footer>
    </div>
  );
};
