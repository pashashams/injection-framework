/* Floating admin toolbar shown on the graph page while Edit Mode is on.
   Visible only to admin/superadmin (the parent gates rendering). Uses the
   existing .ifg-btn visual language; admin styles live in the injected CSS. */
import React from "react";
import { Plus, GitBranch, Pencil, Trash2, RotateCcw, ScrollText } from "lucide-react";

export default function AdminToolbar({
  ui,
  selectedTitle,
  onAddNode,
  onAddBranch,
  onEditSelected,
  onDeleteSelected,
  onRefresh,
  onAuditLog, // optional (Phase 2)
  busy,
}) {
  const hasSelection = !!selectedTitle;
  return (
    <div className="ifg-admin-toolbar" role="toolbar" aria-label={ui.adminToolbar}>
      <span className="ifg-admin-badge">{ui.editModeOn}</span>

      <button className="ifg-btn ifg-admin-btn" onClick={onAddNode} disabled={busy}>
        <Plus size={14} strokeWidth={1.8} /> <span>{ui.addNode}</span>
      </button>

      <button className="ifg-btn ifg-admin-btn" onClick={onAddBranch} disabled={busy}>
        <GitBranch size={14} strokeWidth={1.8} /> <span>{ui.addBranch}</span>
      </button>

      <span className="ifg-divider" aria-hidden />

      <button
        className="ifg-btn ifg-admin-btn"
        onClick={onEditSelected}
        disabled={busy || !hasSelection}
        title={hasSelection ? `${ui.editSelected}: ${selectedTitle}` : ui.selectNodeFirst}
      >
        <Pencil size={14} strokeWidth={1.8} /> <span>{ui.editSelected}</span>
      </button>

      <button
        className="ifg-btn ifg-admin-btn ifg-admin-danger"
        onClick={onDeleteSelected}
        disabled={busy || !hasSelection}
        title={hasSelection ? `${ui.deleteSelected}: ${selectedTitle}` : ui.selectNodeFirst}
      >
        <Trash2 size={14} strokeWidth={1.8} /> <span>{ui.deleteSelected}</span>
      </button>

      <span className="ifg-divider" aria-hidden />

      <button className="ifg-btn ifg-admin-btn" onClick={onRefresh} disabled={busy} title={ui.refreshHint}>
        <RotateCcw size={14} strokeWidth={1.8} /> <span>{ui.refresh}</span>
      </button>

      {onAuditLog && (
        <button className="ifg-btn ifg-admin-btn" onClick={onAuditLog} disabled={busy}>
          <ScrollText size={14} strokeWidth={1.8} /> <span>{ui.auditLog}</span>
        </button>
      )}
    </div>
  );
}
