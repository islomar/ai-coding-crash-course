import { useEffect, useRef, useState } from "react";
import { Link, useFetcher, useNavigation, useSearchParams } from "react-router";
import { CheckCircle2, HelpCircle, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Textarea } from "~/components/ui/textarea";
import { UserAvatar } from "~/components/user-avatar";
import {
  formatCommentDate,
  MAX_COMMENT_LENGTH,
  normalizeCommentBody,
  THREADS_PER_PAGE,
} from "~/lib/comments";
import { cn } from "~/lib/utils";
import type { action } from "~/routes/api.lessons.$lessonId.comments";
import type { CommentView, ThreadView } from "~/services/commentService";

type Discussion = {
  isModerator: boolean;
  threads: ThreadView[];
  totalThreads: number;
};

/** Submits a comment action, reporting errors and calling back on success. */
function useCommentAction(lessonId: number, onSuccess?: () => void) {
  const fetcher = useFetcher<typeof action>();
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
  });

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.ok) {
      onSuccessRef.current?.();
    } else {
      toast.error(fetcher.data.error);
    }
  }, [fetcher.state, fetcher.data]);

  return {
    pending: fetcher.state !== "idle",
    submit: (fields: Record<string, string>) =>
      fetcher.submit(fields, {
        method: "post",
        action: `/api/lessons/${lessonId}/comments`,
      }),
  };
}

export function LessonDiscussion({
  lessonId,
  courseSlug,
  discussion,
}: {
  lessonId: number;
  courseSlug: string;
  /** Null when the viewer isn't allowed to take part. */
  discussion: Discussion | null;
}) {
  return (
    <section
      id="discussion"
      aria-labelledby="discussion-heading"
      className="mt-10 border-t pt-8"
    >
      <h2
        id="discussion-heading"
        className="mb-6 flex items-center gap-2 text-xl font-semibold"
      >
        <MessageSquare className="size-5" />
        Discussion
      </h2>

      {discussion ? (
        <DiscussionThreads lessonId={lessonId} discussion={discussion} />
      ) : (
        <Card>
          <CardContent className="py-8 text-center">
            <p className="mb-4 text-muted-foreground">
              Enroll to join the discussion.
            </p>
            <Button asChild variant="outline">
              <Link to={`/courses/${courseSlug}`}>View course</Link>
            </Button>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

function DiscussionThreads({
  lessonId,
  discussion,
}: {
  lessonId: number;
  discussion: Discussion;
}) {
  const { threads, totalThreads, isModerator } = discussion;
  const [searchParams] = useSearchParams();
  const navigation = useNavigation();

  const loadMoreParams = new URLSearchParams(searchParams);
  loadMoreParams.set("comments", String(threads.length + THREADS_PER_PAGE));

  return (
    <>
      <NewThreadForm lessonId={lessonId} />

      {threads.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No comments yet. Start the discussion!
        </p>
      ) : (
        <ul className="mt-8 space-y-6">
          {threads.map((thread) => (
            <li key={thread.id}>
              <Thread
                lessonId={lessonId}
                thread={thread}
                isModerator={isModerator}
                highlighted={searchParams.get("thread") === String(thread.id)}
              />
            </li>
          ))}
        </ul>
      )}

      {threads.length < totalThreads && (
        <div className="mt-6 text-center">
          <Button asChild variant="outline" size="sm">
            <Link to={`?${loadMoreParams}`} preventScrollReset replace>
              {navigation.state === "loading"
                ? "Loading..."
                : `Load more (${totalThreads - threads.length})`}
            </Link>
          </Button>
        </div>
      )}
    </>
  );
}

function CommentTextarea({
  value,
  onChange,
  label,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  autoFocus?: boolean;
}) {
  const length = normalizeCommentBody(value).length;
  const tooLong = length > MAX_COMMENT_LENGTH;

  return (
    <div>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        aria-invalid={tooLong}
        placeholder={label}
        autoFocus={autoFocus}
      />
      {length > MAX_COMMENT_LENGTH * 0.9 && (
        <p
          className={cn(
            "mt-1 text-right text-xs text-muted-foreground",
            tooLong && "text-destructive"
          )}
        >
          {length} / {MAX_COMMENT_LENGTH}
        </p>
      )}
    </div>
  );
}

function isValidBody(body: string) {
  const { length } = normalizeCommentBody(body);
  return length > 0 && length <= MAX_COMMENT_LENGTH;
}

function NewThreadForm({ lessonId }: { lessonId: number }) {
  const [body, setBody] = useState("");
  const [isQuestion, setIsQuestion] = useState(true);
  const { submit, pending } = useCommentAction(lessonId, () => {
    setBody("");
    setIsQuestion(true);
  });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit({ intent: "create", body, isQuestion: String(isQuestion) });
      }}
    >
      <CommentTextarea
        value={body}
        onChange={setBody}
        label="Ask a question or share a thought"
      />
      <div className="flex items-center justify-between gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={isQuestion}
            onChange={(e) => setIsQuestion(e.target.checked)}
            className="size-4 accent-primary"
          />
          This is a question
        </label>
        <Button type="submit" disabled={pending || !isValidBody(body)}>
          {pending ? "Posting..." : "Post"}
        </Button>
      </div>
    </form>
  );
}

function Thread({
  lessonId,
  thread,
  isModerator,
  highlighted,
}: {
  lessonId: number;
  thread: ThreadView;
  isModerator: boolean;
  highlighted: boolean;
}) {
  const [replying, setReplying] = useState(false);
  const answeredAction = useCommentAction(lessonId);

  return (
    <article
      id={`comment-${thread.id}`}
      className={cn(
        "scroll-mt-6 rounded-lg border p-4",
        highlighted && "border-primary"
      )}
    >
      {thread.isQuestion && (
        <div
          className={cn(
            "mb-3 flex items-center gap-1.5 text-xs font-medium",
            thread.answered
              ? "text-green-700 dark:text-green-400"
              : "text-amber-700 dark:text-amber-400"
          )}
        >
          {thread.answered ? (
            <CheckCircle2 className="size-4" />
          ) : (
            <HelpCircle className="size-4" />
          )}
          {thread.answered ? "Answered" : "Question"}
        </div>
      )}

      <Comment lessonId={lessonId} comment={thread}>
        {!thread.deleted && (
          <CommentButton onClick={() => setReplying(true)}>Reply</CommentButton>
        )}
        {thread.canMarkAnswered && (
          <CommentButton
            disabled={answeredAction.pending}
            onClick={() =>
              answeredAction.submit({
                intent: "set-answered",
                threadId: String(thread.id),
                answered: String(!thread.answered),
              })
            }
          >
            {thread.answered ? "Mark as unanswered" : "Mark as answered"}
          </CommentButton>
        )}
      </Comment>

      {(thread.replies.length > 0 || (replying && !thread.deleted)) && (
        <div className="mt-4 ml-4 space-y-4 border-l pl-4">
          {thread.replies.map((reply) => (
            <Comment key={reply.id} lessonId={lessonId} comment={reply} />
          ))}
          {replying && !thread.deleted && (
            <ReplyForm
              lessonId={lessonId}
              threadId={thread.id}
              offerMarkAnswered={
                isModerator && thread.isQuestion && !thread.answered
              }
              onClose={() => setReplying(false)}
            />
          )}
        </div>
      )}
    </article>
  );
}

function ReplyForm({
  lessonId,
  threadId,
  offerMarkAnswered,
  onClose,
}: {
  lessonId: number;
  threadId: number;
  offerMarkAnswered: boolean;
  onClose: () => void;
}) {
  const [body, setBody] = useState("");
  const { submit, pending } = useCommentAction(lessonId, onClose);
  const disabled = pending || !isValidBody(body);

  function send(markAnswered: boolean) {
    submit({
      intent: "reply",
      threadId: String(threadId),
      body,
      markAnswered: String(markAnswered),
    });
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        send(false);
      }}
    >
      <CommentTextarea
        value={body}
        onChange={setBody}
        label="Write a reply"
        autoFocus
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={disabled}>
          Reply
        </Button>
        {offerMarkAnswered && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => send(true)}
          >
            Reply and mark answered
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function CommentButton(props: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className="font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
    />
  );
}

function Comment({
  lessonId,
  comment,
  children,
}: {
  lessonId: number;
  comment: CommentView;
  /** Extra actions, shown before Edit and Delete. */
  children?: React.ReactNode;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "confirm-delete">("view");
  const [draft, setDraft] = useState("");
  const { submit, pending } = useCommentAction(lessonId, () => setMode("view"));

  if (!comment.author) {
    return (
      <p className="text-sm text-muted-foreground italic">Comment deleted</p>
    );
  }

  const { author } = comment;

  return (
    <div className="flex gap-3">
      <UserAvatar
        name={author.name}
        avatarUrl={author.avatarUrl}
        className="shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-medium">{author.name}</span>
          {author.badge && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
              {author.badge}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            <time dateTime={comment.createdAt}>
              {formatCommentDate(comment.createdAt)}
            </time>
            {comment.edited && " · edited"}
          </span>
        </div>

        {mode === "edit" ? (
          <form
            className="mt-2 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              submit({
                intent: "edit",
                commentId: String(comment.id),
                body: draft,
              });
            }}
          >
            <CommentTextarea
              value={draft}
              onChange={setDraft}
              label="Edit comment"
              autoFocus
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={pending || !isValidBody(draft)}
              >
                Save
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setMode("view")}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <p className="mt-1 text-sm break-words whitespace-pre-wrap">
            {comment.body}
          </p>
        )}

        {mode === "view" && (
          <div className="mt-2 flex flex-wrap gap-3 text-xs">
            {children}
            {comment.canEdit && (
              <CommentButton
                onClick={() => {
                  setDraft(comment.body);
                  setMode("edit");
                }}
              >
                Edit
              </CommentButton>
            )}
            {comment.canDelete && (
              <CommentButton onClick={() => setMode("confirm-delete")}>
                Delete
              </CommentButton>
            )}
          </div>
        )}

        {mode === "confirm-delete" && (
          <div className="mt-2 flex items-center gap-2 text-xs">
            <span className="text-destructive">Delete this comment?</span>
            <Button
              variant="destructive"
              size="sm"
              className="h-7 text-xs"
              disabled={pending}
              onClick={() =>
                submit({ intent: "delete", commentId: String(comment.id) })
              }
            >
              Confirm
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setMode("view")}
            >
              Cancel
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
