import { useId, useState, type FormEvent } from "react";
import type { NagareApi } from "./api";
import { PlusIcon } from "./icons";
import type { Card } from "./types";

export function CardCreator({ api, project, lanes, initialLane, onCreated, onCancel, onError }: { api: NagareApi; project: string; lanes: string[]; initialLane?: string; onCreated: (card: Card) => void; onCancel: () => void; onError: (error: unknown) => void }) {
  const [title, setTitle] = useState("");
  const [lane, setLane] = useState(initialLane ?? lanes[0] ?? "General");
  const [externalId, setExternalId] = useState("");
  const [creating, setCreating] = useState(false);
  const field = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    try { onCreated(await api.createCard(project, { title: title.trim(), lane: lane.trim(), ...(externalId ? { externalId } : {}) })); }
    catch (error) { setCreating(false); onError(error); }
  };
  return (
    <form className="quick-create" aria-labelledby={field} onSubmit={(event) => void submit(event)}>
      <h2 id={field}><PlusIcon />New card</h2>
      <div className="create-fields">
        <div className="form-field">
          <label htmlFor={field + "-title"}>Card title</label>
          <input id={field + "-title"} name="title" value={title} onChange={(event) => setTitle(event.currentTarget.value)}
            required pattern=".*\S.*" autoFocus placeholder="What needs doing?" />
        </div>
        <div className="form-field">
          <label htmlFor={field + "-lane"}>Lane</label>
          <input id={field + "-lane"} name="lane" list="known-lanes" value={lane} onChange={(event) => setLane(event.currentTarget.value)} required pattern=".*\S.*" />
          <datalist id="known-lanes">{lanes.map((item) => <option value={item} key={item} />)}</datalist>
        </div>
        <div className="form-field">
          <label htmlFor={field + "-external"}>External ID (optional)</label>
          <input id={field + "-external"} name="externalId" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            aria-describedby={field + "-hint"} value={externalId} onChange={(event) => setExternalId(event.currentTarget.value)} maxLength={200} />
        </div>
      </div>
      <div className="create-actions">
        <p id={field + "-hint"} className="field-note">An external ID must be unique in this project and cannot be changed later.</p>
        <div className="form-actions">
          <button type="button" disabled={creating} onClick={onCancel}>Cancel</button>
          <button className="primary-button" type="submit" aria-disabled={creating}>{creating ? "Creating…" : "Create card"}</button>
        </div>
      </div>
    </form>
  );
}
