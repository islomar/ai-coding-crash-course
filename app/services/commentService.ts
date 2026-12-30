import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  courses,
  enrollments,
  lessonComments,
  lessons,
  modules,
  users,
  UserRole,
} from "~/db/schema";
import { MAX_COMMENT_LENGTH, normalizeCommentBody } from "~/lib/comments";
import { checkPppAccess } from "~/lib/ppp";
import { findPurchase } from "~/services/purchaseService";

// ─── Comment Service ───
// Handles lesson discussions: threads, replies, answered questions, moderation.
// Owns the permission rules, so routes must go through getDiscussionAccess and
// pass its result to every mutation.
// Uses positional parameters (project convention).

/** A rule violation that is safe to show to the user. */
export class CommentError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = "CommentError";
  }
}

// ─── Access ───

export type DiscussionAccess =
  | { allowed: true; userId: number; isModerator: boolean }
  | { allowed: false; reason: "not-enrolled" | "ppp-blocked" };

type AllowedAccess = Extract<DiscussionAccess, { allowed: true }>;

/**
 * Who can take part in a course's discussions: its instructor and admins (as
 * moderators), and enrolled students who aren't blocked by regional pricing.
 * An instructor of a different course is treated like any other student.
 */
export function getDiscussionAccess(
  userId: number | null,
  courseId: number,
  currentCountry: string | null
): DiscussionAccess {
  const denied = { allowed: false, reason: "not-enrolled" } as const;
  if (userId === null) return denied;

  const user = db.select().from(users).where(eq(users.id, userId)).get();
  const course = db.select().from(courses).where(eq(courses.id, courseId)).get();
  if (!user || !course) return denied;

  const isCourseInstructor =
    user.role === UserRole.Instructor && course.instructorId === userId;
  if (user.role === UserRole.Admin || isCourseInstructor) {
    return { allowed: true, userId, isModerator: true };
  }

  const enrollment = db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(
      and(eq(enrollments.userId, userId), eq(enrollments.courseId, courseId))
    )
    .get();
  if (!enrollment) return denied;

  const purchase = findPurchase(userId, courseId);
  const { blocked } = checkPppAccess(
    course.price,
    course.pppEnabled,
    purchase?.country ?? null,
    currentCountry
  );
  if (blocked) return { allowed: false, reason: "ppp-blocked" };

  return { allowed: true, userId, isModerator: false };
}

// ─── Reading ───

const commentColumns = {
  id: lessonComments.id,
  parentId: lessonComments.parentId,
  body: lessonComments.body,
  isQuestion: lessonComments.isQuestion,
  answeredAt: lessonComments.answeredAt,
  editedAt: lessonComments.editedAt,
  deletedAt: lessonComments.deletedAt,
  createdAt: lessonComments.createdAt,
  authorId: users.id,
  authorName: users.name,
  authorAvatarUrl: users.avatarUrl,
  authorRole: users.role,
  courseInstructorId: courses.instructorId,
};

function selectComments() {
  return db
    .select(commentColumns)
    .from(lessonComments)
    .innerJoin(users, eq(lessonComments.userId, users.id))
    .innerJoin(lessons, eq(lessonComments.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id));
}

type CommentRow = NonNullable<
  ReturnType<ReturnType<typeof selectComments>["get"]>
>;

function toCommentView(row: CommentRow, access: AllowedAccess) {
  const deleted = row.deletedAt !== null;
  const isAuthor = row.authorId === access.userId;

  return {
    id: row.id,
    deleted,
    body: deleted ? "" : row.body,
    createdAt: row.createdAt,
    edited: !deleted && row.editedAt !== null,
    // A placeholder must not reveal who wrote the deleted comment.
    author: deleted
      ? null
      : {
          name: row.authorName,
          avatarUrl: row.authorAvatarUrl,
          badge:
            row.authorId === row.courseInstructorId
              ? ("Instructor" as const)
              : row.authorRole === UserRole.Admin
                ? ("Admin" as const)
                : null,
        },
    canEdit: !deleted && isAuthor,
    canDelete: !deleted && (isAuthor || access.isModerator),
  };
}

export type CommentView = ReturnType<typeof toCommentView>;
export type ThreadView = CommentView & {
  isQuestion: boolean;
  answered: boolean;
  canMarkAnswered: boolean;
  replies: CommentView[];
};

/**
 * The newest threads on a lesson, each with all its replies (oldest first).
 * Pass `includeThreadId` to extend the list far enough to reach that thread.
 */
export function getLessonThreads(
  lessonId: number,
  access: AllowedAccess,
  limit: number,
  includeThreadId: number | null
): { threads: ThreadView[]; totalThreads: number } {
  const isRootOfLesson = and(
    eq(lessonComments.lessonId, lessonId),
    isNull(lessonComments.parentId)
  );
  const newestFirst = [desc(lessonComments.createdAt), desc(lessonComments.id)];

  const rootIds = db
    .select({ id: lessonComments.id })
    .from(lessonComments)
    .where(isRootOfLesson)
    .orderBy(...newestFirst)
    .all()
    .map((row) => row.id);

  const includedIndex =
    includeThreadId === null ? -1 : rootIds.indexOf(includeThreadId);
  const effectiveLimit = Math.max(limit, includedIndex + 1);

  const roots = selectComments()
    .where(isRootOfLesson)
    .orderBy(...newestFirst)
    .limit(effectiveLimit)
    .all();

  const replies =
    roots.length === 0
      ? []
      : selectComments()
          .where(
            inArray(
              lessonComments.parentId,
              roots.map((root) => root.id)
            )
          )
          .orderBy(asc(lessonComments.createdAt), asc(lessonComments.id))
          .all();

  const repliesByThread = new Map<number, CommentView[]>();
  for (const reply of replies) {
    const list = repliesByThread.get(reply.parentId!) ?? [];
    list.push(toCommentView(reply, access));
    repliesByThread.set(reply.parentId!, list);
  }

  const threads = roots.map((root) => {
    const view = toCommentView(root, access);
    const isQuestion = root.isQuestion && !view.deleted;
    return {
      ...view,
      isQuestion,
      answered: isQuestion && root.answeredAt !== null,
      canMarkAnswered:
        isQuestion && (access.isModerator || root.authorId === access.userId),
      replies: repliesByThread.get(root.id) ?? [],
    };
  });

  return { threads, totalThreads: rootIds.length };
}

function isUnansweredQuestion() {
  return and(
    isNull(lessonComments.parentId),
    eq(lessonComments.isQuestion, true),
    isNull(lessonComments.answeredAt),
    isNull(lessonComments.deletedAt)
  );
}

/** A course's open questions across all lessons, longest-waiting first. */
export function getUnansweredQuestions(courseId: number) {
  return db
    .select({
      id: lessonComments.id,
      body: lessonComments.body,
      createdAt: lessonComments.createdAt,
      authorName: users.name,
      authorAvatarUrl: users.avatarUrl,
      lessonId: lessons.id,
      lessonTitle: lessons.title,
      replyCount: sql<number>`(select count(*) from lesson_comments as replies where replies.parent_id = ${lessonComments.id})`,
    })
    .from(lessonComments)
    .innerJoin(users, eq(lessonComments.userId, users.id))
    .innerJoin(lessons, eq(lessonComments.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(and(eq(modules.courseId, courseId), isUnansweredQuestion()))
    .orderBy(asc(lessonComments.createdAt), asc(lessonComments.id))
    .all();
}

/** Open question counts for many courses in one query. */
export function getUnansweredCounts(courseIds: number[]): Map<number, number> {
  const counts = new Map(courseIds.map((id) => [id, 0]));
  if (courseIds.length === 0) return counts;

  const rows = db
    .select({ courseId: modules.courseId, count: sql<number>`count(*)` })
    .from(lessonComments)
    .innerJoin(lessons, eq(lessonComments.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(and(inArray(modules.courseId, courseIds), isUnansweredQuestion()))
    .groupBy(modules.courseId)
    .all();

  for (const row of rows) counts.set(row.courseId, row.count);
  return counts;
}

/** Comments per lesson, not counting deleted placeholders. */
export function getCommentCountsByLesson(
  courseId: number
): Record<number, number> {
  const rows = db
    .select({
      lessonId: lessonComments.lessonId,
      count: sql<number>`count(*)`,
    })
    .from(lessonComments)
    .innerJoin(lessons, eq(lessonComments.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(and(eq(modules.courseId, courseId), isNull(lessonComments.deletedAt)))
    .groupBy(lessonComments.lessonId)
    .all();

  return Object.fromEntries(rows.map((row) => [row.lessonId, row.count]));
}

// ─── Writing ───

function validateBody(rawBody: string) {
  const body = normalizeCommentBody(rawBody);
  if (body.length === 0) {
    throw new CommentError("Comment cannot be empty.", 400);
  }
  if (body.length > MAX_COMMENT_LENGTH) {
    throw new CommentError(
      `Comment cannot be longer than ${MAX_COMMENT_LENGTH} characters.`,
      400
    );
  }
  return body;
}

/** Finds a live comment, treating one from another lesson as missing. */
function requireComment(commentId: number, lessonId: number) {
  const comment = db
    .select()
    .from(lessonComments)
    .where(
      and(
        eq(lessonComments.id, commentId),
        eq(lessonComments.lessonId, lessonId),
        isNull(lessonComments.deletedAt)
      )
    )
    .get();
  if (!comment) throw new CommentError("Comment not found.", 404);
  return comment;
}

export function createThread(
  lessonId: number,
  access: AllowedAccess,
  rawBody: string,
  isQuestion: boolean
) {
  const body = validateBody(rawBody);
  return db
    .insert(lessonComments)
    .values({ lessonId, userId: access.userId, body, isQuestion })
    .returning()
    .get();
}

export function replyToThread(
  threadId: number,
  lessonId: number,
  access: AllowedAccess,
  rawBody: string,
  markAnswered: boolean
) {
  const body = validateBody(rawBody);
  const thread = requireComment(threadId, lessonId);

  if (thread.parentId !== null) {
    throw new CommentError("You can only reply to a top-level comment.", 400);
  }
  if (markAnswered && !access.isModerator) {
    throw new CommentError("Only instructors can reply and mark answered.", 403);
  }

  return db.transaction((tx) => {
    const reply = tx
      .insert(lessonComments)
      .values({ lessonId, userId: access.userId, parentId: threadId, body })
      .returning()
      .get();

    if (markAnswered && thread.isQuestion) {
      tx.update(lessonComments)
        .set({ answeredAt: new Date().toISOString() })
        .where(eq(lessonComments.id, threadId))
        .run();
    }
    return reply;
  });
}

export function editComment(
  commentId: number,
  lessonId: number,
  access: AllowedAccess,
  rawBody: string
) {
  const comment = requireComment(commentId, lessonId);
  if (comment.userId !== access.userId) {
    throw new CommentError("You can only edit your own comments.", 403);
  }

  const body = validateBody(rawBody);
  if (body === comment.body) return comment;

  return db
    .update(lessonComments)
    .set({ body, editedAt: new Date().toISOString() })
    .where(eq(lessonComments.id, commentId))
    .returning()
    .get();
}

export function setThreadAnswered(
  threadId: number,
  lessonId: number,
  access: AllowedAccess,
  answered: boolean
) {
  const thread = requireComment(threadId, lessonId);
  if (thread.parentId !== null || !thread.isQuestion) {
    throw new CommentError("Only questions can be marked as answered.", 400);
  }
  if (thread.userId !== access.userId && !access.isModerator) {
    throw new CommentError(
      "Only the person who asked or an instructor can change this.",
      403
    );
  }

  return db
    .update(lessonComments)
    .set({ answeredAt: answered ? new Date().toISOString() : null })
    .where(eq(lessonComments.id, threadId))
    .returning()
    .get();
}

/**
 * Deletes a comment. A thread with replies keeps an empty placeholder so other
 * people's answers survive; the placeholder goes once its last reply does.
 */
export function deleteComment(
  commentId: number,
  lessonId: number,
  access: AllowedAccess
) {
  const comment = requireComment(commentId, lessonId);
  if (comment.userId !== access.userId && !access.isModerator) {
    throw new CommentError("You can only delete your own comments.", 403);
  }

  db.transaction((tx) => {
    const hasReplies = (threadId: number) =>
      !!tx
        .select({ id: lessonComments.id })
        .from(lessonComments)
        .where(eq(lessonComments.parentId, threadId))
        .get();

    if (comment.parentId === null && hasReplies(commentId)) {
      tx.update(lessonComments)
        .set({ body: "", deletedAt: new Date().toISOString() })
        .where(eq(lessonComments.id, commentId))
        .run();
      return;
    }

    tx.delete(lessonComments).where(eq(lessonComments.id, commentId)).run();

    if (comment.parentId !== null && !hasReplies(comment.parentId)) {
      tx.delete(lessonComments)
        .where(
          and(
            eq(lessonComments.id, comment.parentId),
            sql`${lessonComments.deletedAt} is not null`
          )
        )
        .run();
    }
  });
}
