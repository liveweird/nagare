import { useId, type RefObject } from "react";
import { BOARD_FLAGS, FLAG_LABELS, boardCutoff, type BoardFilters } from "./boardFilters";
import { ChevronIcon, CloseIcon } from "./icons";
import { STATUS_LABEL, type Status } from "./types";
import "./board-search.css";

interface BoardSearchPanelProps {
  id: string;
  titleInput: RefObject<HTMLInputElement | null>;
  criteria: BoardFilters;
  onChange: (filters: BoardFilters) => void;
  onClear: () => void;
  statuses: readonly Status[];
  lanes: readonly string[];
  tags: readonly string[];
}

function FilterChoices<T extends string>({ name, options, selected, label, onChange, hint, empty }: {
  name: string;
  options: readonly T[];
  selected: readonly T[];
  label?: (value: T) => string;
  onChange: (selected: T[]) => void;
  hint: string;
  empty?: string;
}) {
  const id = useId();
  const choices = [...new Set([...options, ...selected])];
  return (
    <details className="board-filter-group" data-selected={selected.length > 0 || undefined}>
      <summary aria-describedby={selected.length ? `${id}-count` : undefined}>
        <ChevronIcon />
        <span>{name}</span>
        {selected.length > 0 && <span id={`${id}-count`} className="board-filter-count" aria-hidden="true">
          {selected.length}<span className="sr-only"> selected</span>
        </span>}
      </summary>
      {choices.length > 0 ? (
        <fieldset aria-describedby={`${id}-hint`}>
          <legend className="sr-only">{name}</legend>
          <p id={`${id}-hint`}>{hint}</p>
          <div className="board-filter-options">
            {choices.map((choice) => (
              <label key={choice}>
                <input type="checkbox" checked={selected.includes(choice)} onChange={(event) => {
                  onChange(event.currentTarget.checked ? [...selected, choice] : selected.filter((item) => item !== choice));
                }} />
                <span>{label ? label(choice) : choice}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : <p>{empty}</p>}
    </details>
  );
}

export function BoardSearchPanel({ id, titleInput, criteria, onChange, onClear, statuses, lanes, tags }: BoardSearchPanelProps) {
  const invalidTime = criteria.changedAmount !== "" && boardCutoff(criteria, 0) === null;
  const tagOptions = criteria.tag && !tags.includes(criteria.tag) ? [...tags, criteria.tag] : tags;
  return (
    <section className="board-search" id={id} aria-label="Board search filters">
      <div className="board-search-content">
        <div className="board-search-text">
          <label>Title
            <input ref={titleInput} type="search" value={criteria.title} onChange={(event) => onChange({ ...criteria, title: event.currentTarget.value })} />
          </label>
          <label>Description
            <input type="search" value={criteria.description} onChange={(event) => onChange({ ...criteria, description: event.currentTarget.value })} />
          </label>
          <label>Tag
            <select value={criteria.tag} onChange={(event) => onChange({ ...criteria, tag: event.currentTarget.value })}>
              <option value="">Any tag</option>
              {tagOptions.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
            </select>
          </label>
        </div>
        <div className="board-search-choices">
          <FilterChoices name="Statuses" options={statuses} selected={criteria.statuses}
            label={(status) => STATUS_LABEL[status]} onChange={(statuses) => onChange({ ...criteria, statuses })}
            hint="Match any selected status." />
          <FilterChoices name="Lanes" options={lanes} selected={criteria.lanes}
            onChange={(lanes) => onChange({ ...criteria, lanes })}
            hint="Match any selected lane." empty="No lanes on this board." />
          <FilterChoices name="Flags" options={BOARD_FLAGS} selected={criteria.flags}
            label={(flag) => FLAG_LABELS[flag]} onChange={(flags) => onChange({ ...criteria, flags })}
            hint="Match all selected flags." />
        </div>
        <div className="board-search-actions">
          <div className="board-search-recent">
            <label>Changed in the last
              <input type="number" min={1} step={1} inputMode="numeric" value={criteria.changedAmount}
                aria-invalid={invalidTime || undefined} aria-describedby={invalidTime ? `${id}-time-error` : undefined}
                onChange={(event) => onChange({ ...criteria, changedAmount: event.currentTarget.value })} />
            </label>
            <label>
              <span className="sr-only">Time unit</span>
              <select value={criteria.changedUnit} onChange={(event) => {
                onChange({ ...criteria, changedUnit: event.currentTarget.value as BoardFilters["changedUnit"] });
              }}>
                <option value="minutes">Minutes</option>
                <option value="hours">Hours</option>
                <option value="days">Days</option>
              </select>
            </label>
            {invalidTime && <p id={`${id}-time-error`} className="form-error">Enter a positive whole number for this time unit.</p>}
          </div>
          <button type="button" className="action-with-icon" onClick={onClear}><CloseIcon /> Clear filters</button>
        </div>
      </div>
    </section>
  );
}
