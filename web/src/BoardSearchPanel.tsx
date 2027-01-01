import { useId, type RefObject } from "react";
import { BOARD_FLAGS, FLAG_LABELS, boardCutoff, type BoardFilters, type BoardTimeWindow } from "./boardFilters";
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

function FilterChoices<T extends string>({ name, group, options, selected, label, onChange, hint, empty }: {
  name: string;
  group: string;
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
    <details name={group} className="board-filter-group" data-selected={selected.length > 0 || undefined}>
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

function TimeWindowFilter({ label, unitLabel, value, onChange }: {
  label: string;
  unitLabel: string;
  value: BoardTimeWindow;
  onChange: (value: BoardTimeWindow) => void;
}) {
  const errorId = useId();
  const invalid = value.amount !== "" && boardCutoff(value, 0) === null;
  return (
    <div className="board-search-window">
      <label>{label}
        <input type="number" min={1} step={1} inputMode="numeric" value={value.amount}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
          onChange={(event) => onChange({ ...value, amount: event.currentTarget.value })} />
      </label>
      <label>
        <span className="sr-only">{unitLabel}</span>
        <select value={value.unit} onChange={(event) => onChange({ ...value, unit: event.currentTarget.value as BoardTimeWindow["unit"] })}>
          <option value="minutes">Minutes</option>
          <option value="hours">Hours</option>
          <option value="days">Days</option>
        </select>
      </label>
      {invalid && <p id={errorId} className="form-error">Enter a positive whole number for this time unit.</p>}
    </div>
  );
}

export function BoardSearchPanel({ id, titleInput, criteria, onChange, onClear, statuses, lanes, tags }: BoardSearchPanelProps) {
  return (
    <search className="board-search" id={id} aria-label="Board search filters">
      <div className="board-search-content">
        <div className="board-search-primary">
          <label>Title
            <input ref={titleInput} type="search" value={criteria.title} onChange={(event) => onChange({ ...criteria, title: event.currentTarget.value })} />
          </label>
          <label>Card ID
            <input type="search" inputMode="numeric" value={criteria.cardId} onChange={(event) => onChange({ ...criteria, cardId: event.currentTarget.value })} />
          </label>
          <button type="button" className="action-with-icon" onClick={onClear}><CloseIcon /> Clear filters</button>
        </div>
        <details className="board-search-more">
          <summary><ChevronIcon /> More filters</summary>
          <div className="board-search-extra">
            <label>Description
              <input type="search" value={criteria.description} onChange={(event) => onChange({ ...criteria, description: event.currentTarget.value })} />
            </label>
            <div className="board-search-choices">
              <FilterChoices name="Statuses" group={id} options={statuses} selected={criteria.statuses}
                label={(status) => STATUS_LABEL[status]} onChange={(statuses) => onChange({ ...criteria, statuses })}
                hint="Match any selected status." />
              <FilterChoices name="Lanes" group={id} options={lanes} selected={criteria.lanes}
                onChange={(lanes) => onChange({ ...criteria, lanes })}
                hint="Match any selected lane." empty="No lanes on this board." />
              <FilterChoices name="Tags" group={id} options={tags} selected={criteria.tags}
                onChange={(tags) => onChange({ ...criteria, tags })}
                hint="Match all selected tags." empty="No tags on this board." />
              <FilterChoices name="Flags" group={id} options={BOARD_FLAGS} selected={criteria.flags}
                label={(flag) => FLAG_LABELS[flag]} onChange={(flags) => onChange({ ...criteria, flags })}
                hint="Match all selected flags." />
            </div>
            <div className="board-search-windows">
              <TimeWindowFilter label="Changed in the last" unitLabel="Time unit for recent changes"
                value={criteria.changed} onChange={(changed) => onChange({ ...criteria, changed })} />
              <TimeWindowFilter label="Not changed in the last" unitLabel="Time unit for inactivity"
                value={criteria.unchanged} onChange={(unchanged) => onChange({ ...criteria, unchanged })} />
            </div>
          </div>
        </details>
      </div>
    </search>
  );
}
