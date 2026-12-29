import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import {
  getCourseRatingSummaries,
  getCourseRatingSummary,
  getUserRatingForCourse,
  rateCourse,
} from "./ratingService";
import { enrollUser } from "./enrollmentService";

function createEnrolledStudent(email: string, courseId: number) {
  const student = testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Student })
    .returning()
    .get();
  enrollUser(student.id, courseId, false, false);
  return student;
}

function createCourse(slug: string) {
  return testDb
    .insert(schema.courses)
    .values({
      title: slug,
      slug,
      description: slug,
      instructorId: base.instructor.id,
      categoryId: base.category.id,
      status: schema.CourseStatus.Published,
    })
    .returning()
    .get();
}

describe("ratingService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("rateCourse", () => {
    it("saves a rating from an enrolled student", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      const saved = rateCourse(base.user.id, base.course.id, 4);

      expect(saved.rating).toBe(4);
      expect(getUserRatingForCourse(base.user.id, base.course.id)).toBe(4);
    });

    it("replaces the existing rating when rating again", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      rateCourse(base.user.id, base.course.id, 2);
      rateCourse(base.user.id, base.course.id, 5);

      expect(getCourseRatingSummary(base.course.id)).toEqual({
        average: 5,
        count: 1,
      });
    });

    it.each([0, 6, -1, 3.5, NaN])("rejects a rating of %s", (rating) => {
      enrollUser(base.user.id, base.course.id, false, false);

      expect(() =>
        rateCourse(base.user.id, base.course.id, rating)
      ).toThrowError("Rating must be a whole number from 1 to 5");
    });

    it("throws when the user is not enrolled", () => {
      expect(() => rateCourse(base.user.id, base.course.id, 4)).toThrowError(
        "User is not enrolled in this course"
      );
    });

    it("throws when the instructor rates their own course, even if enrolled", () => {
      enrollUser(base.instructor.id, base.course.id, false, false);

      expect(() =>
        rateCourse(base.instructor.id, base.course.id, 5)
      ).toThrowError("Instructors cannot rate their own course");
    });

    it("throws when the course does not exist", () => {
      expect(() => rateCourse(base.user.id, 9999, 4)).toThrowError(
        "Course not found"
      );
    });
  });

  describe("getUserRatingForCourse", () => {
    it("returns null when the user has not rated the course", () => {
      expect(getUserRatingForCourse(base.user.id, base.course.id)).toBeNull();
    });
  });

  describe("getCourseRatingSummary", () => {
    it("averages ratings across students", () => {
      const a = createEnrolledStudent("a@example.com", base.course.id);
      const b = createEnrolledStudent("b@example.com", base.course.id);
      rateCourse(a.id, base.course.id, 4);
      rateCourse(b.id, base.course.id, 5);

      expect(getCourseRatingSummary(base.course.id)).toEqual({
        average: 4.5,
        count: 2,
      });
    });

    it("returns a null average when there are no ratings", () => {
      expect(getCourseRatingSummary(base.course.id)).toEqual({
        average: null,
        count: 0,
      });
    });
  });

  describe("getCourseRatingSummaries", () => {
    it("returns separate summaries per course and omits unrated ones", () => {
      const second = createCourse("second");
      const unrated = createCourse("unrated");
      const a = createEnrolledStudent("a@example.com", base.course.id);
      const b = createEnrolledStudent("b@example.com", base.course.id);
      enrollUser(a.id, second.id, false, false);
      rateCourse(a.id, base.course.id, 2);
      rateCourse(b.id, base.course.id, 3);
      rateCourse(a.id, second.id, 5);

      const summaries = getCourseRatingSummaries([
        base.course.id,
        second.id,
        unrated.id,
      ]);

      expect(summaries.get(base.course.id)).toEqual({ average: 2.5, count: 2 });
      expect(summaries.get(second.id)).toEqual({ average: 5, count: 1 });
      expect(summaries.has(unrated.id)).toBe(false);
    });

    it("returns an empty map for no courses", () => {
      expect(getCourseRatingSummaries([]).size).toBe(0);
    });
  });

  describe("database constraints", () => {
    function insertRating(rating: number) {
      return testDb
        .insert(schema.courseRatings)
        .values({ userId: base.user.id, courseId: base.course.id, rating })
        .run();
    }

    it.each([0, 6, 3.5])("rejects a stored rating of %s", (rating) => {
      expect(() => insertRating(rating)).toThrowError();
    });

    it("rejects a second row for the same user and course", () => {
      insertRating(3);
      expect(() => insertRating(4)).toThrowError();
    });
  });
});
