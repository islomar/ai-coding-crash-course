import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { MAX_COMMENT_LENGTH } from "~/lib/comments";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import {
  createThread,
  deleteComment,
  editComment,
  getCommentCountsByLesson,
  getDiscussionAccess,
  getLessonThreads,
  getUnansweredCounts,
  getUnansweredQuestions,
  replyToThread,
  setThreadAnswered,
} from "./commentService";
import { createLesson, deleteLesson, getLessonById } from "./lessonService";
import { createModule, deleteModule, getModuleById } from "./moduleService";

type Access = Extract<
  ReturnType<typeof getDiscussionAccess>,
  { allowed: true }
>;

let moduleId: number;
let lessonId: number;
let otherLessonId: number;
let student: Access;
let otherStudent: Access;
let instructor: Access;

function createUser(name: string, role: schema.UserRole) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name}@example.com`, role })
    .returning()
    .get();
}

function enroll(userId: number) {
  testDb
    .insert(schema.enrollments)
    .values({ userId, courseId: base.course.id })
    .run();
}

function accessFor(userId: number): Access {
  const access = getDiscussionAccess(userId, base.course.id, null);
  if (!access.allowed) throw new Error("Expected access");
  return access;
}

function findComment(id: number) {
  return testDb
    .select()
    .from(schema.lessonComments)
    .where(eq(schema.lessonComments.id, id))
    .get();
}

function threadsFor(access: Access, limit = 20, include: number | null = null) {
  return getLessonThreads(lessonId, access, limit, include);
}

describe("commentService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
    moduleId = createModule(base.course.id, "Module", 1).id;
    lessonId = createLesson(moduleId, "Lesson", null, null, 1, null).id;
    otherLessonId = createLesson(moduleId, "Other", null, null, 2, null).id;

    const classmate = createUser("classmate", schema.UserRole.Student);
    enroll(base.user.id);
    enroll(classmate.id);
    student = accessFor(base.user.id);
    otherStudent = accessFor(classmate.id);
    instructor = accessFor(base.instructor.id);
  });

  describe("getDiscussionAccess", () => {
    const check = (userId: number | null, country: string | null = null) =>
      getDiscussionAccess(userId, base.course.id, country);

    it("denies anonymous visitors, unknown users and unenrolled students", () => {
      const outsider = createUser("outsider", schema.UserRole.Student);
      const denied = { allowed: false, reason: "not-enrolled" };

      expect(check(null)).toEqual(denied);
      expect(check(9999)).toEqual(denied);
      expect(check(outsider.id)).toEqual(denied);
    });

    it("lets enrolled students in without moderator rights", () => {
      expect(check(base.user.id)).toMatchObject({
        allowed: true,
        isModerator: false,
      });
    });

    it("makes the course's instructor and admins moderators", () => {
      const admin = createUser("admin", schema.UserRole.Admin);

      expect(check(base.instructor.id)).toMatchObject({ isModerator: true });
      expect(check(admin.id)).toMatchObject({ isModerator: true });
    });

    it("treats an instructor of another course like a student", () => {
      const other = createUser("other", schema.UserRole.Instructor);
      expect(check(other.id).allowed).toBe(false);

      enroll(other.id);
      expect(check(other.id)).toMatchObject({
        allowed: true,
        isModerator: false,
      });
    });

    it("blocks a discounted purchase used from another country", () => {
      testDb
        .update(schema.courses)
        .set({ price: 5000, pppEnabled: true })
        .run();
      testDb
        .insert(schema.purchases)
        .values({
          userId: base.user.id,
          courseId: base.course.id,
          pricePaid: 2500,
          country: "IN",
        })
        .run();

      expect(check(base.user.id, "US")).toEqual({
        allowed: false,
        reason: "ppp-blocked",
      });
      expect(check(base.user.id, "IN").allowed).toBe(true);
    });

    it.each(Object.values(schema.CourseStatus))(
      "ignores a course status of %s",
      (status) => {
        testDb.update(schema.courses).set({ status }).run();
        expect(check(base.user.id).allowed).toBe(true);
      }
    );
  });

  describe("body validation", () => {
    it("rejects blank and overlong comments", () => {
      expect(() => createThread(lessonId, student, " \r\n ", true)).toThrow(
        "cannot be empty"
      );
      expect(() =>
        createThread(lessonId, student, "a".repeat(MAX_COMMENT_LENGTH + 1), true)
      ).toThrow("cannot be longer");
    });

    it("counts a CRLF line break as one character", () => {
      const body = "a\r\n".repeat(MAX_COMMENT_LENGTH / 2 - 1) + "ab";
      const thread = createThread(lessonId, student, body, true);
      expect(thread.body).toHaveLength(MAX_COMMENT_LENGTH);
      expect(thread.body).not.toContain("\r");
    });
  });

  describe("replyToThread", () => {
    it("adds replies oldest first", () => {
      const thread = createThread(lessonId, student, "Q", true);
      replyToThread(thread.id, lessonId, otherStudent, "First", false);
      replyToThread(thread.id, lessonId, instructor, "Second", false);

      const [view] = threadsFor(student).threads;
      expect(view.replies.map((r) => r.body)).toEqual(["First", "Second"]);
      expect(view.answered).toBe(false);
    });

    it("rejects replies to replies, deleted threads and other lessons", () => {
      const thread = createThread(lessonId, student, "Q", true);
      const reply = replyToThread(thread.id, lessonId, student, "R", false);
      expect(() =>
        replyToThread(reply.id, lessonId, student, "Nested", false)
      ).toThrow("top-level");
      expect(() =>
        replyToThread(thread.id, otherLessonId, student, "Wrong", false)
      ).toThrow("not found");

      deleteComment(thread.id, lessonId, student);
      expect(() =>
        replyToThread(thread.id, lessonId, student, "Late", false)
      ).toThrow("not found");
    });

    it("lets only moderators reply and mark answered", () => {
      const thread = createThread(lessonId, student, "Q", true);
      expect(() =>
        replyToThread(thread.id, lessonId, student, "R", true)
      ).toThrow("Only instructors");
      expect(threadsFor(student).threads[0].replies).toHaveLength(0);

      replyToThread(thread.id, lessonId, instructor, "R", true);
      expect(threadsFor(student).threads[0].answered).toBe(true);
    });
  });

  describe("editComment", () => {
    it("lets authors edit and flags the comment as edited", () => {
      const thread = createThread(lessonId, student, "Before", true);
      expect(threadsFor(student).threads[0].edited).toBe(false);

      editComment(thread.id, lessonId, student, "After");
      expect(threadsFor(student).threads[0]).toMatchObject({
        body: "After",
        edited: true,
      });
    });

    it("stops everyone else, including moderators", () => {
      const thread = createThread(lessonId, student, "Mine", true);
      for (const access of [otherStudent, instructor]) {
        expect(() =>
          editComment(thread.id, lessonId, access, "Hijacked")
        ).toThrow("your own");
      }
      expect(findComment(thread.id)!.body).toBe("Mine");
    });
  });

  describe("setThreadAnswered", () => {
    it("lets the asker and moderators toggle it, but not other students", () => {
      const thread = createThread(lessonId, student, "Q", true);
      const answered = () => threadsFor(student).threads[0].answered;

      setThreadAnswered(thread.id, lessonId, student, true);
      expect(answered()).toBe(true);
      setThreadAnswered(thread.id, lessonId, instructor, false);
      expect(answered()).toBe(false);
      expect(() =>
        setThreadAnswered(thread.id, lessonId, otherStudent, true)
      ).toThrow("Only the person who asked");
    });

    it("applies only to questions", () => {
      const remark = createThread(lessonId, student, "Nice!", false);
      const question = createThread(lessonId, student, "Q", true);
      const reply = replyToThread(question.id, lessonId, student, "R", false);

      for (const id of [remark.id, reply.id]) {
        expect(() => setThreadAnswered(id, lessonId, student, true)).toThrow(
          "Only questions"
        );
      }
    });
  });

  describe("deleteComment", () => {
    it("removes a thread without replies completely", () => {
      const thread = createThread(lessonId, student, "Q", true);
      deleteComment(thread.id, lessonId, student);
      expect(findComment(thread.id)).toBeUndefined();
    });

    it("leaves an anonymous, empty placeholder when there are replies", () => {
      const thread = createThread(lessonId, student, "Secret", true);
      replyToThread(thread.id, lessonId, otherStudent, "Kept", false);
      deleteComment(thread.id, lessonId, student);

      expect(findComment(thread.id)!.body).toBe("");
      const [view] = threadsFor(instructor).threads;
      expect(view).toMatchObject({
        deleted: true,
        body: "",
        author: null,
        isQuestion: false,
        canEdit: false,
        canDelete: false,
      });
      expect(view.replies[0].body).toBe("Kept");
    });

    it("removes the placeholder with its last reply", () => {
      const thread = createThread(lessonId, student, "Q", true);
      const r1 = replyToThread(thread.id, lessonId, student, "1", false);
      const r2 = replyToThread(thread.id, lessonId, student, "2", false);
      deleteComment(thread.id, lessonId, student);

      deleteComment(r1.id, lessonId, student);
      expect(findComment(thread.id)).toBeDefined();
      deleteComment(r2.id, lessonId, student);
      expect(findComment(thread.id)).toBeUndefined();
    });

    it("keeps a live thread when its last reply is deleted", () => {
      const thread = createThread(lessonId, student, "Q", true);
      const reply = replyToThread(thread.id, lessonId, student, "R", false);
      deleteComment(reply.id, lessonId, student);
      expect(findComment(thread.id)!.body).toBe("Q");
    });

    it("lets moderators delete anyone's comment, but not other students", () => {
      const thread = createThread(lessonId, student, "Q", true);
      expect(() => deleteComment(thread.id, lessonId, otherStudent)).toThrow(
        "your own"
      );
      expect(() => deleteComment(thread.id, otherLessonId, instructor)).toThrow(
        "not found"
      );
      deleteComment(thread.id, lessonId, instructor);
      expect(findComment(thread.id)).toBeUndefined();
    });
  });

  describe("getLessonThreads", () => {
    it("returns the newest threads up to the limit, with the total", () => {
      for (const n of [1, 2, 3]) {
        createThread(lessonId, student, `T${n}`, false);
      }
      const { threads, totalThreads } = threadsFor(student, 2);
      expect(threads.map((t) => t.body)).toEqual(["T3", "T2"]);
      expect(totalThreads).toBe(3);
    });

    it("extends the list to reach a linked thread on this lesson only", () => {
      const oldest = createThread(lessonId, student, "Oldest", true);
      createThread(lessonId, student, "Middle", false);
      createThread(lessonId, student, "Newest", false);
      const elsewhere = createThread(otherLessonId, student, "Else", true);

      expect(threadsFor(student, 1, oldest.id).threads).toHaveLength(3);
      expect(threadsFor(student, 1, elsewhere.id).threads).toHaveLength(1);
    });

    it("badges the course instructor and admins, and exposes no emails", () => {
      const admin = createUser("admin", schema.UserRole.Admin);
      const guest = createUser("guest", schema.UserRole.Instructor);
      enroll(guest.id);
      createThread(lessonId, student, "S", false);
      createThread(lessonId, instructor, "I", false);
      createThread(lessonId, accessFor(admin.id), "A", false);
      createThread(lessonId, accessFor(guest.id), "G", false);

      const { threads } = threadsFor(student);
      expect(threads.map((t) => [t.body, t.author!.badge])).toEqual([
        ["G", null],
        ["A", "Admin"],
        ["I", "Instructor"],
        ["S", null],
      ]);
      expect(JSON.stringify(threads)).not.toContain("@example.com");
    });
  });

  describe("unanswered questions", () => {
    it("lists only open questions, longest-waiting first, with counts", () => {
      const first = createThread(lessonId, student, "First", true);
      createThread(otherLessonId, student, "Second", true);
      createThread(lessonId, student, "Remark", false);
      const answered = createThread(lessonId, student, "Answered", true);
      setThreadAnswered(answered.id, lessonId, student, true);
      const deleted = createThread(lessonId, student, "Deleted", true);
      replyToThread(deleted.id, lessonId, student, "R", false);
      deleteComment(deleted.id, lessonId, student);
      replyToThread(first.id, lessonId, instructor, "More detail?", false);

      const questions = getUnansweredQuestions(base.course.id);
      expect(questions.map((q) => [q.body, q.replyCount])).toEqual([
        ["First", 1],
        ["Second", 0],
      ]);
      expect(getUnansweredCounts([base.course.id, 999])).toEqual(
        new Map([
          [base.course.id, 2],
          [999, 0],
        ])
      );
    });
  });

  describe("deleting lessons and modules", () => {
    beforeEach(() => {
      const thread = createThread(lessonId, student, "Q", true);
      replyToThread(thread.id, lessonId, instructor, "A", false);
    });

    const counts = () => getCommentCountsByLesson(base.course.id);

    it("deletes a lesson's comments with it", () => {
      createThread(otherLessonId, student, "Unrelated", true);
      expect(counts()).toEqual({ [lessonId]: 2, [otherLessonId]: 1 });

      deleteLesson(lessonId);
      expect(getLessonById(lessonId)).toBeUndefined();
      expect(counts()).toEqual({ [otherLessonId]: 1 });
    });

    it("deletes a module's comments with it", () => {
      deleteModule(moduleId);
      expect(getModuleById(moduleId)).toBeUndefined();
      expect(testDb.select().from(schema.lessonComments).all()).toEqual([]);
    });

    it("keeps the comments when the lesson or module can't be deleted", () => {
      testDb
        .insert(schema.lessonProgress)
        .values({
          userId: base.user.id,
          lessonId,
          status: schema.LessonProgressStatus.InProgress,
        })
        .run();

      expect(() => deleteLesson(lessonId)).toThrow();
      expect(() => deleteModule(moduleId)).toThrow();
      expect(getLessonById(otherLessonId)).toBeDefined();
      expect(counts()).toEqual({ [lessonId]: 2 });
    });
  });
});
