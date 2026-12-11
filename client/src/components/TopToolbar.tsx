import React from 'react';
import {
  FileText,
  Undo2,
  Redo2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  MoveHorizontal,
  RotateCw,
  Download,
  Eye,
  EyeOff,
  ScanText,
  FolderOpen,
  PanelLeft,
  PanelRight,
  Cpu,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';

interface TopToolbarProps {
  onFitToScreen: () => void;
  onFitToWidth: () => void;
  onOpenExportDialog: () => void;
  onRunOcr: (forceOcr: boolean) => void;
  leftSidebarOpen: boolean;
  setLeftSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  rightSidebarOpen: boolean;
  setRightSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  onFitToScreen,
  onFitToWidth,
  onOpenExportDialog,
  onRunOcr,
  setLeftSidebarOpen,
  setRightSidebarOpen,
}) => {
  const document = useEditorStore((s) => s.document);
  const currentPage = useEditorStore((s) => s.currentPage);
  const pageState = useEditorStore((s) => s.pages[s.currentPage]);
  const zoom = useEditorStore((s) => s.zoom);
  const zoomIn = useEditorStore((s) => s.zoomIn);
  const zoomOut = useEditorStore((s) => s.zoomOut);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const rotateCurrentPage = useEditorStore((s) => s.rotateCurrentPage);
  const showBoundingBoxes = useEditorStore((s) => s.showBoundingBoxes);
  const setShowBoundingBoxes = useEditorStore((s) => s.setShowBoundingBoxes);
  const resetDocument = useEditorStore((s) => s.resetDocument);

  const canUndo = (pageState?.undoStack.length || 0) > 0;
  const canRedo = (pageState?.redoStack.length || 0) > 0;

  const pageType = pageState?.pageType || 'scanned';
  const engineBadge =
    pageType === 'native'
      ? { label: 'Engine A: Native PDF', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
      : pageType === 'hybrid'
        ? { label: 'Hybrid: Native + OCR', color: 'bg-amber-50 text-amber-800 border-amber-200' }
        : { label: 'Engine B: OCR & Inpaint', color: 'bg-indigo-50 text-indigo-700 border-indigo-200' };

  return (
    <header className="h-14 border-b border-slate-200 bg-white px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0 z-20 select-none">
      {/* Left: Brand Logo, Filename, Active Engine Badge & Mobile Sidebar Toggle */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={() => setLeftSidebarOpen((v) => !v)}
          className="lg:hidden p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
          title="Toggle Pages & Text Sidebar"
          aria-label="Toggle Pages & Text Sidebar"
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => resetDocument()}
          className="flex items-center gap-2 text-left group cursor-pointer"
          title="Close document and return to upload homepage"
        >
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-xs group-hover:bg-indigo-700 transition-colors">
            <FileText className="w-4 h-4" />
          </div>
          <span className="font-semibold text-base tracking-tight text-slate-900 hidden sm:inline">
            PhoText <span className="text-indigo-600">Studio</span>
          </span>
        </button>

        <div className="h-4 w-px bg-slate-200 mx-1 hidden sm:block" />

        {document && (
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="text-xs font-medium text-slate-700 truncate max-w-[110px] md:max-w-[180px]"
              title={document.originalFilename}
            >
              {document.originalFilename}
            </span>
            <span
              className={`text-[11px] font-medium px-2 py-0.5 rounded-full border hidden xl:inline-flex items-center gap-1 ${engineBadge.color}`}
              title="Active Document Editing Engine for Current Page"
            >
              <Cpu className="w-3 h-3" />
              {engineBadge.label}
            </span>
            <button
              type="button"
              onClick={() => resetDocument()}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 text-xs inline-flex items-center gap-1 cursor-pointer"
              title="Open another file"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">New File</span>
            </button>
          </div>
        )}
      </div>

      {/* Center: Undo / Redo, Zoom, Fit to Page, Fit to Width, Rotate */}
      <div className="flex items-center gap-1 sm:gap-1.5 bg-slate-100/80 p-1 rounded-xl border border-slate-200/80">
        <button
          type="button"
          onClick={undo}
          disabled={!canUndo}
          className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs disabled:opacity-35 disabled:hover:bg-transparent transition-all cursor-pointer"
          title={`Undo on Page ${currentPage} (Ctrl+Z)`}
          aria-label="Undo"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={redo}
          disabled={!canRedo}
          className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs disabled:opacity-35 disabled:hover:bg-transparent transition-all cursor-pointer"
          title={`Redo on Page ${currentPage} (Ctrl+Y)`}
          aria-label="Redo"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        <div className="h-4 w-px bg-slate-300 mx-0.5" />

        <button
          type="button"
          onClick={zoomOut}
          className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer"
          title="Zoom Out"
          aria-label="Zoom Out"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <span className="text-xs font-mono font-medium text-slate-700 min-w-[46px] text-center">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={zoomIn}
          className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer"
          title="Zoom In"
          aria-label="Zoom In"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onFitToScreen}
          className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer"
          title="Fit to Page"
          aria-label="Fit to Page"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onFitToWidth}
          className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer hidden sm:inline-flex"
          title="Fit to Width"
          aria-label="Fit to Width"
        >
          <MoveHorizontal className="w-4 h-4" />
        </button>

        {document?.format === 'pdf' && (
          <>
            <div className="h-4 w-px bg-slate-300 mx-0.5 hidden sm:block" />
            <button
              type="button"
              onClick={rotateCurrentPage}
              className="p-1.5 rounded-lg text-slate-700 hover:bg-white hover:shadow-2xs transition-all cursor-pointer hidden sm:inline-flex"
              title="Rotate Page 90° Clockwise"
              aria-label="Rotate Page 90° Clockwise"
            >
              <RotateCw className="w-4 h-4" />
            </button>
          </>
        )}
      </div>

      {/* Right: Bounding Box Toggle, Re-Scan OCR, Download & Mobile Inspector Toggle */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={() => setShowBoundingBoxes(!showBoundingBoxes)}
          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
            showBoundingBoxes
              ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
          }`}
          title="Toggle Text Region Highlights"
        >
          {showBoundingBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          <span className="hidden md:inline">Regions</span>
        </button>

        <button
          type="button"
          disabled={pageState?.ocrLoading}
          onClick={() => onRunOcr(true)}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
          title="Force full-page neural OCR scan on current page"
        >
          <ScanText className="w-3.5 h-3.5 text-indigo-600" />
          <span className="hidden md:inline">
            {pageState?.ocrLoading ? 'Scanning...' : 'Full OCR'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenExportDialog}
          className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
        >
          <Download className="w-4 h-4" />
          <span>Download</span>
        </button>

        <button
          type="button"
          onClick={() => setRightSidebarOpen((v) => !v)}
          className="lg:hidden p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
          title="Toggle Typography & Font Inspector"
          aria-label="Toggle Typography & Font Inspector"
        >
          <PanelRight className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
