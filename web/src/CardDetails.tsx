import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { AgentActivityDetails } from "./AgentActivity";
import { ApiError, type NagareApi } from "./api";
import { cardCommentCount } from "./boardSnapshot";
import { CardDependencies } from "./CardDependencies";
import { CardStatusHistory } from "./CardStatusHistory";
import { CardWorkflows } from "./CardWorkflows";
import { errorMessage } from "./errors";
import { AttentionIcon, CommentIcon, CopyLinkIcon, EditIcon, FocusIcon, MoveIcon, NotesIcon, SaveIcon } from "./icons";
import { cardHref } from "./routes";
import { TaskDetailsFrame } from "./TaskDetailsFrame";
import { commentTime } from "./time";
import { STATUSES, STATUS_LABEL, type Board, type Card, type CardComment, type Status } from "./types";
import "./card-move.css";

function cardDescription(card: Card): string {
  return card.description ?? "";
}

function cardTags(card: Card): string[] {
  return card.tags ?? [];
}

function parseTags(value: string): { tags?: string[]; error?: string } {
  const tags = value.split(/\r\n?|\n/).map((tag) => tag.trim()).filter(Boolean);
  if (tags.length > 10) return { error: "Use no more than 10 tags." };
  if (tags.some((tag) => Array.from(tag).length > 40)) return { error: "Each tag can contain up to 40 characters." };
  if (new Set(tags).size !== tags.length) return { error: "Each tag must be unique." };
  return { tags };
}

export function CardDetails({ api, project, card, board, archived = false, suspendModal, feedbackMoveRequested = false, onFeedbackMovePrepared, onOpenCard, onUpdated, onArchived, onRestored, onBoardChanged, onClose }: {
  api: NagareApi; project: string; card: Card; board: Board; archived?: boolean; suspendModal?: boolean;
  feedbackMoveRequested?: boolean; onFeedbackMovePrepared?: () => void;
  onOpenCard?: (card: Card) => void;
  onUpdated: (card: Card) => void; onArchived?: (card: Card) => void; onRestored?: (card: Card) => void;
  onBoardChanged?: () => void; onClose: () => void;
}) {
  const titleId = useId();
  const laneId = useId();
  const descriptionId = useId();
  const tagsId = useId();
  const commentId = useId();
  const moveId = useId();
  const [linkNotice, setLinkNotice] = useState("");
  const [showMove, setShowMove] = useState(false);
  const [status, setStatus] = useState<Status>(card.status);
  const [beforeCardId, setBeforeCardId] = useState("");
  const [moveFeedback, setMoveFeedback] = useState("");
  const [answer, setAnswer] = useState("");
  const [editingDetails, setEditingDetails] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftLane, setDraftLane] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [detailsVersion, setDetailsVersion] = useState(card.version);
  const [detailsConflict, setDetailsConflict] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [comments, setComments] = useState<CardComment[]>([]);
  const [commentsBefore, setCommentsBefore] = useState<string | null>(null);
  const [nextCommentsBefore, setNextCommentsBefore] = useState<string | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moveTrigger = useRef<HTMLButtonElement>(null);
  const moveStatusField = useRef<HTMLSelectElement>(null);
  const focusMoveStatus = useRef(false);
  const moveFeedbackField = useRef<HTMLTextAreaElement>(null);
  const detailsCancel = useRef<HTMLButtonElement>(null);
  const commentsMounted = useRef(true);
  const commentsReadSequence = useRef(0);
  const pendingOlderComments = useRef(false);
  const latestCommentCount = useRef(cardCommentCount(card));
  const previousCommentCount = useRef(cardCommentCount(card));
  const pendingCommentWrite = useRef(false);
  const retryComment = useRef<{ draft: string; body: string; requestId: string } | null>(null);
  // Keep the submit buttons focusable while rejecting repeated submissions.
  const pendingWrite = useRef(false);
  useEffect(() => { setStatus(card.status); setBeforeCardId(""); }, [card.id, card.status]);
  useEffect(() => {
    setEditingDetails(false);
    setDraftTitle(card.title);
    setDraftLane(card.lane);
    setDraftDescription(cardDescription(card));
    setDraftTags(cardTags(card).join("\n"));
    setDetailsVersion(card.version);
    setDetailsConflict(false);
    setDetailsError(null);
  }, [project, card.id]);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [card.id]);
  useEffect(() => {
    if (!busy && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [busy]);
  useLayoutEffect(() => {
    if (feedbackMoveRequested && card.status === "feedback") {
      focusMoveStatus.current = false;
      setBeforeCardId("");
      if (!showMove || status !== "ready") {
        setShowMove(true);
        setStatus("ready");
        return;
      }
      moveFeedbackField.current?.focus();
    } else if (showMove && focusMoveStatus.current) {
      focusMoveStatus.current = false;
      moveStatusField.current?.focus();
    }
    if (feedbackMoveRequested) onFeedbackMovePrepared?.();
  }, [feedbackMoveRequested, card.status, showMove, status, onFeedbackMovePrepared]);
  latestCommentCount.current = cardCommentCount(card);
  const loadComments = useCallback(async (before: string | null) => {
    if (!commentsMounted.current) return;
    const sequence = ++commentsReadSequence.current;
    pendingOlderComments.current = before !== null;
    setCommentsLoading(true);
    setCommentsError(null);
    try {
      const page = await api.comments(project, card.id, before ?? undefined);
      if (!commentsMounted.current || commentsReadSequence.current !== sequence) return;
      setComments(page.comments);
      setCommentsBefore(before);
      setNextCommentsBefore(page.nextBefore);
    } catch (error) {
      if (commentsMounted.current && commentsReadSequence.current === sequence) setCommentsError(errorMessage(error));
    } finally {
      if (commentsMounted.current && commentsReadSequence.current === sequence) {
        pendingOlderComments.current = false;
        setCommentsLoading(false);
      }
    }
  }, [api, project, card.id]);
  useEffect(() => {
    commentsMounted.current = true;
    void loadComments(null);
    return () => { commentsMounted.current = false; commentsReadSequence.current += 1; };
  }, [loadComments]);
  useEffect(() => {
    const count = cardCommentCount(card);
    if (previousCommentCount.current === count) return;
    if (commentsBefore === null && pendingOlderComments.current) return;
    previousCommentCount.current = count;
    if (commentsBefore === null) void loadComments(null);
  }, [card, commentsBefore, commentsLoading, loadComments]);
  const reportActionError = (error: unknown) => setActionError(errorMessage(error));
  const run = async (action: () => Promise<Card>, handleError: (error: unknown) => void = reportActionError, apply: (card: Card) => void = onUpdated): Promise<Card | null> => {
    if (pendingWrite.current) return null;
    pendingWrite.current = true;
    setActionError(null);
    setBusy(true);
    try {
      const updated = await action();
      apply(updated);
      return updated;
    } catch (error) {
      handleError(error);
      return null;
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  };
  const beginDetailsEdit = () => {
    setDraftTitle(card.title);
    setDraftLane(card.lane);
    setDraftDescription(cardDescription(card));
    setDraftTags(cardTags(card).join("\n"));
    setDetailsVersion(card.version);
    setDetailsConflict(false);
    setDetailsError(null);
    setEditingDetails(true);
  };
  const reloadDetails = () => {
    void run(async () => {
      const refreshed = await api.board(project);
      const latest = refreshed.cards.find((candidate) => candidate.id === card.id);
      if (!latest) throw new Error("This card is no longer available.");
      return latest;
    }).then((latest) => {
      if (!latest) return;
      setDraftTitle(latest.title);
      setDraftLane(latest.lane);
      setDraftDescription(cardDescription(latest));
      setDraftTags(cardTags(latest).join("\n"));
      setDetailsVersion(latest.version);
      setDetailsConflict(false);
      setDetailsError(null);
    });
  };
  const saveDetails = () => {
    const title = draftTitle.trim();
    const lane = draftLane.trim();
    if (!title || !lane) {
      setDetailsError("Title and lane are required.");
      return;
    }
    const description = draftDescription.trim();
    if (Array.from(description).length > 4_000) {
      setDetailsError("The description can contain up to 4000 characters.");
      return;
    }
    const parsed = parseTags(draftTags);
    if (!parsed.tags) {
      setDetailsError(parsed.error ?? "The tags are invalid.");
      return;
    }
    setDetailsError(null);
    setDetailsConflict(false);
    void run(
      () => api.updateCardDetails(project, card.id, { title, lane, description, tags: parsed.tags!, expectedVersion: detailsVersion }),
      (error) => {
        if (error instanceof ApiError && error.status === 409) setDetailsConflict(true);
        else reportActionError(error);
      },
    ).then((updated) => {
      if (!updated) return;
      setEditingDetails(false);
      setDetailsVersion(updated.version);
    });
  };
  const submitComment = async () => {
    if (pendingCommentWrite.current) return;
    const body = commentDraft.trim();
    if (!body) {
      setCommentsError("Write a comment before adding it.");
      return;
    }
    if (Array.from(body).length > 4_000) {
      setCommentsError("A comment can contain up to 4000 characters.");
      return;
    }
    const request = retryComment.current?.draft === commentDraft
      ? retryComment.current
      : { draft: commentDraft, body, requestId: crypto.randomUUID() };
    retryComment.current = request;
    pendingCommentWrite.current = true;
    setCommentBusy(true);
    setCommentsError(null);
    try {
      const result = await api.addComment(project, card.id, request.body, request.requestId);
      if (retryComment.current === request) retryComment.current = null;
      onUpdated(result.card);
      if (commentsMounted.current) {
        setCommentDraft((current) => current === request.draft ? "" : current);
        void loadComments(null);
      }
    } catch (error) {
      const requestMayHaveCommitted = !(error instanceof ApiError) || error.status === 408 || error.status >= 500;
      if (!requestMayHaveCommitted && retryComment.current === request) retryComment.current = null;
      if (commentsMounted.current) setCommentsError(errorMessage(error));
    } finally {
      pendingCommentWrite.current = false;
      if (commentsMounted.current) setCommentBusy(false);
    }
  };
  const targetCards = board.cards.filter((candidate) => candidate.status === status && candidate.id !== card.id).sort((a, b) => a.rank - b.rank);
  const returningForChanges = card.status === "feedback" && status === "ready";
  const hasFeedbackDraft = card.status === "feedback" && moveFeedback.trim() !== "";
  const archiveBlockedByDraft = editingDetails || commentBusy || commentDraft.trim() !== ""
    || hasFeedbackDraft || status !== card.status || beforeCardId !== "";
  const closeMove = () => {
    setShowMove(false);
    moveTrigger.current?.focus({ preventScroll: true });
  };
  const handleMoveEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !showMove) return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy) closeMove();
  };
  const cancelMove = () => {
    if (busy) return;
    setStatus(card.status);
    setBeforeCardId("");
    setMoveFeedback("");
    closeMove();
  };
  const applyMove = (event: FormEvent) => {
    event.preventDefault();
    const feedback = returningForChanges ? moveFeedback.trim() : "";
    if (Array.from(feedback).length > 4_000) {
      setActionError("Feedback can contain up to 4000 characters.");
      return;
    }
    void run(() => api.moveCard(project, card, status, beforeCardId || undefined, feedback)).then((moved) => {
      if (!moved) return;
      setBeforeCardId("");
      if (returningForChanges) setMoveFeedback("");
      closeMove();
    });
  };
  const copyCardLink = async () => {
    try {
      await navigator.clipboard.writeText(new URL(cardHref(project, card.id), window.location.origin).href);
      setLinkNotice("Link copied.");
    } catch {
      setLinkNotice("Could not copy the link. Copy the address from your browser.");
    }
  };
  const toggleFocus = () => {
    const expectedVersion = card.version;
    void run(() => api.updateCardDetails(project, card.id, { focused: !card.focused, expectedVersion })).then((updated) => {
      if (updated) setDetailsVersion((version) => version === expectedVersion ? updated.version : version);
    });
  };
  return (
    <TaskDetailsFrame titleId={`${titleId}-card-title`} label={`Card details: ${card.title}`} onClose={onClose} suspendModal={suspendModal}
      notice={actionError && <div className="error-banner"><span role="alert">{actionError}</span><button type="button" onClick={() => {
        heading.current?.focus({ preventScroll: true });
        setActionError(null);
      }}>Dismiss</button></div>}
      header={
        <div>
          <div className="detail-context">
            <span className="detail-status" data-status={card.status}>{STATUS_LABEL[card.status]}</span>
            <span>{card.lane}</span><span>#{card.id}</span>{archived && <span>Archived</span>}
          </div>
          <h2 ref={heading} id={`${titleId}-card-title`} tabIndex={-1}>{card.title}</h2>
          <div className="card-link-actions">
            <button type="button" className="action-with-icon" onClick={() => void copyCardLink()}><CopyLinkIcon /> Copy link</button>
            {archived
              ? card.focused && <span className="card-focus"><FocusIcon filled /> Focus</span>
              : <button type="button" className="action-with-icon" aria-pressed={card.focused === true} aria-disabled={busy} onClick={toggleFocus}>
                <FocusIcon filled={card.focused} /> Focus
              </button>}
            {!archived && <button ref={moveTrigger} type="button" className="action-with-icon card-move-trigger" aria-label="Move card"
              title="Move card" aria-expanded={showMove} aria-controls={showMove ? moveId : undefined} aria-disabled={busy}
              onKeyDown={handleMoveEscape} onClick={() => {
                if (busy) return;
                if (showMove) closeMove();
                else {
                  focusMoveStatus.current = true;
                  setShowMove(true);
                }
              }}><MoveIcon /></button>}
            {!archived && <CardWorkflows api={api} project={project} card={card} board={board} onUpdated={onUpdated}
              onBoardChanged={onBoardChanged ?? (() => undefined)} onError={reportActionError} ownerBusy={busy}
              archiveDisabledReason={archiveBlockedByDraft ? "Finish editing or clear your draft before archiving." : undefined}
              onArchive={onArchived ? async (expectedVersion) => Boolean(await run(
                () => api.archiveCard(project, { ...card, version: expectedVersion }),
                (error) => { throw error; },
                onArchived,
              )) : undefined} />}
            <span role="status">{linkNotice}</span>
          </div>
        </div>
      }>
      {!archived && showMove && <section id={moveId} className="details-section card-move-panel" onKeyDown={handleMoveEscape}>
        {card.status === "feedback" && <p className="field-note">Move to Ready for changes, Release to approve shipping, or Done if the work needs no release.</p>}
        {card.status === "releasing" && <p className="field-note">Move to Done after all required release steps succeed.</p>}
        <form aria-label="Move card" onSubmit={applyMove}>
          <label>Status<select ref={moveStatusField} value={status} disabled={busy}
            onChange={(event) => { setStatus(event.currentTarget.value as Status); setBeforeCardId(""); }}>
            {STATUSES.map((item) => <option value={item} key={item}>{STATUS_LABEL[item]}</option>)}
          </select></label>
          <label>Place before<select value={beforeCardId} disabled={busy} onChange={(event) => setBeforeCardId(event.currentTarget.value)}>
            <option value="">End of column</option>
            {targetCards.map((candidate) => <option value={candidate.id} key={candidate.id}>{candidate.title}</option>)}
          </select></label>
          {returningForChanges && <label className="move-feedback">Feedback (optional)<textarea ref={moveFeedbackField} value={moveFeedback} rows={3}
            maxLength={8_000} readOnly={busy} onChange={(event) => setMoveFeedback(event.currentTarget.value)} /></label>}
          <div className="form-actions card-move-actions">
            <button type="submit" className="primary-button action-with-icon" aria-disabled={busy}><MoveIcon /> Apply move</button>
            <button type="button" aria-disabled={busy} onClick={cancelMove}>Cancel move</button>
          </div>
        </form>
      </section>}
      {card.attention && (
        <section className={card.attention.blocking ? "attention-panel blocking" : "attention-panel"}>
          <strong><AttentionIcon />{card.attention.blocking ? "Blocking question" : "Attention requested"}</strong>
          <p>{card.attention.question}</p>
          {!archived && <form onSubmit={(event) => { event.preventDefault(); void run(() => api.resolveAttention(project, card, answer.trim())).then((succeeded) => { if (succeeded) setAnswer(""); }); }}>
            <label>Your answer<textarea value={answer} onChange={(event) => setAnswer(event.currentTarget.value)} rows={3} required /></label>
            <button className="primary-button" aria-disabled={busy}>Answer and resolve</button>
          </form>}
        </section>
      )}
      {card.lastAnswer && <section className="last-answer"><span>Latest answer</span><p>{card.lastAnswer}</p></section>}
      <section className="details-section card-content">
        <div className="details-heading"><h3 id={titleId + "-heading"}><NotesIcon />Details</h3>{!archived && !editingDetails && <button type="button" className="action-with-icon" onClick={beginDetailsEdit}><EditIcon /> Edit details</button>}</div>
        {editingDetails ? (
          <form aria-labelledby={titleId + "-heading"} onSubmit={(event) => { event.preventDefault(); saveDetails(); }} onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            detailsCancel.current?.focus();
          }}>
            {(detailsConflict || card.version !== detailsVersion) && (
              <div className="inline-conflict" role="alert">
                <span>This card changed while you were editing.</span>
                <button type="button" aria-disabled={busy} onClick={reloadDetails}>Reload latest</button>
              </div>
            )}
            {detailsError && <p className="form-error" role="alert">{detailsError}</p>}
            <div className="form-field"><label htmlFor={titleId}>Title</label><input id={titleId} name="title" autoFocus pattern=".*\S.*" value={draftTitle} onChange={(event) => setDraftTitle(event.currentTarget.value)} required /></div>
            <div className="form-field"><label htmlFor={laneId}>Lane</label><input id={laneId} name="lane" pattern=".*\S.*" list={`${laneId}-options`} value={draftLane} onChange={(event) => setDraftLane(event.currentTarget.value)} required /><datalist id={`${laneId}-options`}>{(board.lanes ?? Array.from(new Set(board.cards.map((candidate) => candidate.lane)))).map((lane) => <option key={lane} value={lane} />)}</datalist></div>
            <div className="form-field"><label htmlFor={descriptionId}>Description</label><textarea id={descriptionId} name="description" placeholder="Add context or acceptance criteria" value={draftDescription} onChange={(event) => setDraftDescription(event.currentTarget.value)} rows={6} /></div>
            <div className="form-field"><label htmlFor={tagsId}>Tags, one per line</label><textarea id={tagsId} name="tags" aria-describedby={tagsId + "-hint"} value={draftTags} onChange={(event) => setDraftTags(event.currentTarget.value)} rows={2} /><span className="field-note" id={tagsId + "-hint"}>Up to 10 unique tags, 40 characters each.</span></div>
            <div className="form-actions">
              <button className="primary-button action-with-icon" aria-disabled={busy}><SaveIcon /> Save details</button>
              <button ref={detailsCancel} type="button" aria-disabled={busy} onClick={() => { if (!busy) setEditingDetails(false); }}>Cancel</button>
            </div>
          </form>
        ) : (
          <>
            {cardDescription(card)
              ? <div className="details-copy"><Markdown remarkPlugins={[remarkGfm, remarkBreaks]}>{cardDescription(card)}</Markdown></div>
              : <p className="empty-copy">No description yet.</p>}
            {cardTags(card).length > 0 && <div className="tag-list" aria-label="Tags">{cardTags(card).map((tag) => <span key={tag}>{tag}</span>)}</div>}
          </>
        )}
      </section>
      <AgentActivityDetails card={card} />
      <CardDependencies api={api} project={project} card={card} board={board} archived={archived} onOpen={onOpenCard} onUpdated={onUpdated} onBoardChanged={onBoardChanged ?? (() => undefined)} />
      <CardStatusHistory api={api} project={project} card={card} />
      <section className="details-section comments-section" aria-labelledby={`${commentId}-heading`}>
        <div className="details-heading">
          <h3 id={`${commentId}-heading`}><CommentIcon />Comments <span className="comment-count">{cardCommentCount(card)}</span></h3>
          {commentsBefore !== null && <button type="button" onClick={() => void loadComments(null)}>Latest comments</button>}
        </div>
        {commentsLoading && comments.length === 0 ? <p className="empty-copy">Loading comments…</p> : comments.length === 0 ? <p className="empty-copy">No comments yet.</p> : (
          <ol className="comment-list">
            {comments.map((comment) => (
              <li key={comment.id}>
                <header><strong>{comment.author === "owner" ? "Owner" : "Agent"}</strong><time dateTime={comment.createdAt}>{commentTime(comment.createdAt)}</time></header>
                <p>{comment.body}</p>
              </li>
            ))}
          </ol>
        )}
        {commentsError && <p className="form-error" role="alert">{commentsError}</p>}
        <div className="comment-pagination">
          {nextCommentsBefore && <button type="button" aria-disabled={commentsLoading} onClick={() => { if (!commentsLoading) void loadComments(nextCommentsBefore); }}>Older comments</button>}
          {commentsBefore !== null && latestCommentCount.current > comments.length && <span>{latestCommentCount.current} total</span>}
        </div>
        {!archived && <form onSubmit={(event) => { event.preventDefault(); void submitComment(); }} onKeyDown={(event) => {
          if (event.key !== "Escape" || !commentDraft) return;
          event.preventDefault();
          event.stopPropagation();
        }}>
          <div className="form-field">
            <label htmlFor={commentId}>Comment</label>
            <textarea id={commentId} placeholder="Share an update or leave a note" value={commentDraft} onChange={(event) => {
              const value = event.currentTarget.value;
              setCommentDraft(value);
              if (retryComment.current?.draft !== value) retryComment.current = null;
            }} rows={2} maxLength={8_000} />
          </div>
          <button className="primary-button action-with-icon" aria-disabled={commentBusy}><CommentIcon /> Add comment</button>
        </form>}
      </section>
      {archived && (
        <section className="details-section archive-actions">
          <h3>Archived card</h3>
          <button className="primary-button" aria-disabled={busy} onClick={() => { if (onRestored) void run(() => api.restoreCard(project, card), reportActionError, onRestored); }}>Restore card</button>
        </section>
      )}
      <footer className="card-metadata"><span>Card {card.id}</span>{card.externalId && <span>External ID: {card.externalId} <button type="button" aria-label="Copy external ID" onClick={() => { if (card.externalId) void navigator.clipboard.writeText(card.externalId).catch(reportActionError); }}>Copy</button></span>}<span>Version {card.version}</span>{archived && <span>Archived</span>}</footer>
    </TaskDetailsFrame>
  );
}
