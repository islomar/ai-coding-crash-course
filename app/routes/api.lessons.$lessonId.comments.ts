import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.lessons.$lessonId.comments";
import { resolveCountry } from "~/lib/country.server";
import { getCurrentUserId } from "~/lib/session";
import { parseFormData, parseParams } from "~/lib/validation";
import {
  CommentError,
  createThread,
  deleteComment,
  editComment,
  getDiscussionAccess,
  replyToThread,
  setThreadAnswered,
} from "~/services/commentService";
import { getLessonById } from "~/services/lessonService";
import { getModuleById } from "~/services/moduleService";

const paramsSchema = z.object({
  lessonId: z.coerce.number().int(),
});

const id = z.coerce.number().int().positive();
const flag = z.enum(["true", "false"]).transform((value) => value === "true");

const commentActionSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("create"), body: z.string(), isQuestion: flag }),
  z.object({
    intent: z.literal("reply"),
    threadId: id,
    body: z.string(),
    markAnswered: flag,
  }),
  z.object({ intent: z.literal("edit"), commentId: id, body: z.string() }),
  z.object({ intent: z.literal("delete"), commentId: id }),
  z.object({
    intent: z.literal("set-answered"),
    threadId: id,
    answered: flag,
  }),
]);

type CommentActionResult = { ok: true } | { ok: false; error: string };

function failure(error: string, status: number) {
  return data<CommentActionResult>({ ok: false, error }, { status });
}

export async function action({ params, request }: Route.ActionArgs) {
  const { lessonId } = parseParams(params, paramsSchema);

  const currentUserId = await getCurrentUserId(request);
  if (!currentUserId) {
    return failure("You must be logged in.", 401);
  }

  const lesson = getLessonById(lessonId);
  const mod = lesson ? getModuleById(lesson.moduleId) : undefined;
  if (!mod) {
    return failure("Lesson not found.", 404);
  }

  const access = getDiscussionAccess(
    currentUserId,
    mod.courseId,
    await resolveCountry(request)
  );
  if (!access.allowed) {
    return failure("You don't have access to this discussion.", 403);
  }

  const parsed = parseFormData(await request.formData(), commentActionSchema);
  if (!parsed.success) {
    return failure("Invalid input.", 400);
  }

  const input = parsed.data;
  try {
    switch (input.intent) {
      case "create":
        createThread(lessonId, access, input.body, input.isQuestion);
        break;
      case "reply":
        replyToThread(
          input.threadId,
          lessonId,
          access,
          input.body,
          input.markAnswered
        );
        break;
      case "edit":
        editComment(input.commentId, lessonId, access, input.body);
        break;
      case "delete":
        deleteComment(input.commentId, lessonId, access);
        break;
      case "set-answered":
        setThreadAnswered(input.threadId, lessonId, access, input.answered);
        break;
    }
  } catch (error) {
    if (error instanceof CommentError) {
      return failure(error.message, error.status);
    }
    throw error;
  }

  return data<CommentActionResult>({ ok: true });
}
