import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, type NagareApi } from "./api";
import { STATUS_LABEL, type Board, type Card, type CardReference, type ChecklistItem } from "./types";

interface Props {
  api: NagareApi;
  project: string;
  card: Card;
  board: Board;
  archived: boolean;
  onOpen?: (card: Card) => void;
  onUpdated: (card: Card) => void;
  onBoardChanged: () => void;
}

function LinkRow({ item, active, onOpen, action }: {
  item: CardReference; active?: Card; onOpen?: (card: Card) => void; action?: ReactNode;
}) {
  return (
    <li className="dependency-row">
      <span className="dependency-name">
        {active && !item.archived && onOpen
          ? <button type="button" onClick={() => onOpen(active)}>{item.title}</button>
          : <span>{item.title}</span>}
        <small>{STATUS_LABEL[item.status]}{item.archived ? " · Archived" : ""}</small>
      </span>
      {action}
    </li>
  );
}

function RelationshipPicker({ label, choices, busy, onSave }: {
  label: string; choices: Card[]; busy: boolean; onSave: (id: string) => Promise<Card | undefined>;
}) {
  const fieldId = useId();
  const [selectedId, setSelectedId] = useState("");
  const canSave = choices.some((choice) => choice.id === selectedId);
  return (
    <form className="dependency-add" onSubmit={(event) => {
      event.preventDefault();
      if (canSave && !busy) {
        void onSave(selectedId).then((updated) => {
          if (updated) setSelectedId((current) => current === selectedId ? "" : current);
        });
      }
    }}>
      <div className="dependency-picker">
        <label htmlFor={fieldId}>{label}</label>
        <select id={fieldId} value={canSave ? selectedId : ""} onChange={(event) => setSelectedId(event.currentTarget.value)}>
          <option value="">Choose a card</option>
          {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.title}</option>)}
        </select>
      </div>
      <button disabled={busy || !canSave}>{label}</button>
    </form>
  );
}

export function CardDependencies({ api, project, card, board, archived, onOpen, onUpdated, onBoardChanged }: Props) {
  const [newItem, setNewItem] = useState("");
  const [blockingLink, setBlockingLink] = useState(true);
  const [editingItem, setEditingItem] = useState<string | null>(null);
  const [itemText, setItemText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ section: "relationships" | "checklist"; message: string } | null>(null);
  const active = new Map(board.cards.filter((candidate) => !candidate.archivedAt).map((candidate) => [candidate.id, candidate]));
  const choices = [...active.values()].filter((candidate) => candidate.id !== card.id).sort((a, b) => a.title.localeCompare(b.title));
  const { parent, children = [], prerequisites = [], dependents = [], checklist = [] } = card;
  const blockedCount = prerequisites.filter((item) => item.blocking !== false && item.status !== "done").length;

  const change = async (section: "relationships" | "checklist", operation: () => Promise<Card>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await operation();
      onUpdated(updated);
      onBoardChanged();
      return updated;
    } catch (reason) {
      setError({ section, message: reason instanceof Error ? reason.message : "Unable to save this change." });
      if (reason instanceof ApiError && reason.status === 409) onBoardChanged();
    } finally {
      setBusy(false);
    }
  };

  const relationship = (subject: Card, action: "set_parent" | "clear_parent" | "add_prerequisite" | "remove_prerequisite", relatedCardId?: string, blocking?: boolean) =>
    change("relationships", () => api.changeRelationship(project, subject.id, {
      expectedVersion: subject.version, action, ...(relatedCardId ? { relatedCardId } : {}), ...(blocking !== undefined ? { blocking } : {}),
    }));

  const checklistChange = (action: "add" | "rename" | "set_checked" | "remove", item?: ChecklistItem, text?: string, checked?: boolean) =>
    change("checklist", () => api.changeChecklist(project, card.id, {
      expectedVersion: card.version,
      action,
      ...(item ? { itemId: item.id } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(checked !== undefined ? { checked } : {}),
    }));

  const submitItem = (event: FormEvent) => {
    event.preventDefault();
    const text = newItem.trim();
    if (!text || text.length > 200 || checklist.length >= 100) return;
    void checklistChange("add", undefined, text).then((updated) => {
      if (updated) setNewItem((current) => current === newItem ? "" : current);
    });
  };

  return (
    <>
      <section className="details-section dependencies-section" aria-labelledby="relationships-heading">
        <h3 id="relationships-heading">Relationships</h3>
        {error?.section === "relationships" && <p className="form-error" role="alert">{error.message}</p>}
        {blockedCount > 0 && (
          <p className="dependency-blocked">
            Waiting on {blockedCount} prerequisite{blockedCount === 1 ? "" : "s"} before In progress, Releasing, or Done.
          </p>
        )}
        <div className="dependency-group">
          <h4>Parent</h4>
          {parent ? (
            <ul><LinkRow item={parent} active={active.get(parent.id)} onOpen={onOpen} action={!archived && (
              <button type="button" disabled={busy} onClick={() => void relationship(card, "clear_parent")}>Clear parent</button>
            )} /></ul>
          ) : <p className="empty-copy">No parent.</p>}
          {!archived && <RelationshipPicker label="Set parent" busy={busy}
            choices={choices.filter((candidate) => candidate.id !== parent?.id)}
            onSave={(id) => relationship(card, "set_parent", id)} />}
        </div>
        <div className="dependency-group">
          <h4>Subtasks <span>{children.length}</span></h4>
          {children.length ? (
            <ul>{children.map((item) => {
              const child = active.get(item.id);
              return <LinkRow key={item.id} item={item} active={child} onOpen={onOpen} action={
                !archived && !item.archived && child?.parent?.id === card.id && (
                  <button type="button" disabled={busy} aria-label={`Remove subtask ${item.title}`}
                    onClick={() => void relationship(child, "clear_parent")}>Remove</button>
                )
              } />;
            })}</ul>
          ) : <p className="empty-copy">No subtasks.</p>}
          {!archived && <RelationshipPicker label="Add subtask" busy={busy}
            choices={choices.filter((candidate) => !candidate.parent)}
            onSave={async (id) => {
              const child = active.get(id);
              if (child && !child.parent) return relationship(child, "set_parent", card.id);
            }} />}
        </div>
        <div className="dependency-group">
          <h4>Prerequisites <span>{prerequisites.length}</span></h4>
          {prerequisites.length ? (
            <ul>{prerequisites.map((item) => <LinkRow key={item.id} item={item} active={active.get(item.id)}
              onOpen={onOpen} action={<div className="dependency-link-actions">
                <small>{item.blocking === false ? "Advisory" : "Blocking"}</small>
                {!archived && <>
                  <button type="button" disabled={busy} aria-label={`Make ${item.title} ${item.blocking === false ? "blocking" : "advisory"}`}
                    onClick={() => void relationship(card, "add_prerequisite", item.id, item.blocking === false)}>{item.blocking === false ? "Make blocking" : "Make advisory"}</button>
                  <button type="button" disabled={busy} aria-label={`Remove prerequisite ${item.title}`}
                    onClick={() => void relationship(card, "remove_prerequisite", item.id)}>Remove</button>
                </>}
              </div>} />)}</ul>
          ) : <p className="empty-copy">No prerequisites.</p>}
          {!archived && <><label className="dependency-mode">Link mode
            <select value={blockingLink ? "blocking" : "advisory"} onChange={(event) => setBlockingLink(event.currentTarget.value === "blocking")}>
              <option value="blocking">Blocking</option><option value="advisory">Advisory</option>
            </select>
          </label><RelationshipPicker label="Add prerequisite" busy={busy} choices={choices.filter((candidate) => !prerequisites.some((link) => link.id === candidate.id))}
            onSave={(id) => relationship(card, "add_prerequisite", id, blockingLink)} /></>}
        </div>
        <div className="dependency-group">
          <h4>Required by <span>{dependents.length}</span></h4>
          {dependents.length ? (
            <ul>{dependents.map((item) => <LinkRow key={item.id} item={item} active={active.get(item.id)} onOpen={onOpen} />)}</ul>
          ) : <p className="empty-copy">No dependent cards.</p>}
        </div>
      </section>
      <section className="details-section checklist-section" aria-labelledby="checklist-heading">
        <h3 id="checklist-heading">Checklist <span>{checklist.filter((item) => item.checked).length}/{checklist.length}</span></h3>
        {error?.section === "checklist" && <p className="form-error" role="alert">{error.message}</p>}
        {checklist.length ? (
          <ul>{checklist.map((item) => (
            <li key={item.id} className="checklist-item" style={{ paddingInlineStart: `${Math.min(Math.max(item.depth ?? 0, 0), 8) * 12}px` }}>
              <label className="checklist-row">
                <input type="checkbox" checked={item.checked} disabled={archived} aria-disabled={busy || undefined}
                  onChange={(event) => void checklistChange("set_checked", item, undefined, event.currentTarget.checked)} />
                <span>{item.text}</span>
              </label>
              {!archived && <div className="checklist-actions">
                {editingItem === item.id ? (
                  <form onSubmit={(event) => {
                    event.preventDefault();
                    const text = itemText.trim();
                    if (text && text.length <= 200) {
                      void checklistChange("rename", item, text).then((updated) => { if (updated) setEditingItem(null); });
                    }
                  }}>
                    <label className="sr-only" htmlFor={`checklist-${item.id}`}>Rename checklist item</label>
                    <input id={`checklist-${item.id}`} value={itemText} onChange={(event) => setItemText(event.currentTarget.value)} maxLength={200} required />
                    <button disabled={busy}>Save</button>
                    <button type="button" disabled={busy} onClick={() => setEditingItem(null)}>Cancel</button>
                  </form>
                ) : (
                  <>
                    <button type="button" disabled={busy} aria-label={`Rename ${item.text}`}
                      onClick={() => { setEditingItem(item.id); setItemText(item.text); }}>Rename</button>
                    <button type="button" disabled={busy} aria-label={`Remove ${item.text}`}
                      onClick={() => void checklistChange("remove", item)}>Remove</button>
                  </>
                )}
              </div>}
            </li>
          ))}</ul>
        ) : <p className="empty-copy">No checklist items.</p>}
        {!archived && (
          <form className="checklist-add" onSubmit={submitItem}>
            <label>Add checklist item
              <input value={newItem} onChange={(event) => setNewItem(event.currentTarget.value)}
                maxLength={200} placeholder="What needs doing?" disabled={checklist.length >= 100} />
            </label>
            <button disabled={busy || !newItem.trim() || checklist.length >= 100}>Add item</button>
          </form>
        )}
      </section>
    </>
  );
}
