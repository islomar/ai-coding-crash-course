import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "~/db";
import { courseRatings, courses } from "~/db/schema";
import { isUserEnrolled } from "~/services/enrollmentService";

// ─── Rating Service ───
// Handles course star ratings (one per user per course) and rating averages.
// Uses positional parameters (project convention).

export function getUserRatingForCourse(userId: number, courseId: number) {
  const result = db
    .select({ rating: courseRatings.rating })
    .from(courseRatings)
    .where(
      and(
        eq(courseRatings.userId, userId),
        eq(courseRatings.courseId, courseId)
      )
    )
    .get();

  return result?.rating ?? null;
}

export function getCourseRatingSummary(courseId: number) {
  const result = db
    .select({
      average: sql<number | null>`avg(${courseRatings.rating})`,
      count: sql<number>`count(*)`,
    })
    .from(courseRatings)
    .where(eq(courseRatings.courseId, courseId))
    .get();

  return { average: result?.average ?? null, count: result?.count ?? 0 };
}

/**
 * Batch version of getCourseRatingSummary, for lists of courses.
 * Courses without ratings are absent from the returned map.
 */
export function getCourseRatingSummaries(courseIds: number[]) {
  const summaries = new Map<number, { average: number; count: number }>();
  if (courseIds.length === 0) return summaries;

  const rows = db
    .select({
      courseId: courseRatings.courseId,
      average: sql<number>`avg(${courseRatings.rating})`,
      count: sql<number>`count(*)`,
    })
    .from(courseRatings)
    .where(inArray(courseRatings.courseId, courseIds))
    .groupBy(courseRatings.courseId)
    .all();

  for (const { courseId, average, count } of rows) {
    summaries.set(courseId, { average, count });
  }

  return summaries;
}

/** Creates the user's rating for a course, or replaces their existing one. */
export function rateCourse(userId: number, courseId: number, rating: number) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new Error("Rating must be a whole number from 1 to 5");
  }

  const course = db
    .select()
    .from(courses)
    .where(eq(courses.id, courseId))
    .get();
  if (!course) {
    throw new Error("Course not found");
  }

  if (course.instructorId === userId) {
    throw new Error("Instructors cannot rate their own course");
  }

  if (!isUserEnrolled(userId, courseId)) {
    throw new Error("User is not enrolled in this course");
  }

  return db
    .insert(courseRatings)
    .values({ userId, courseId, rating })
    .onConflictDoUpdate({
      target: [courseRatings.userId, courseRatings.courseId],
      set: { rating, updatedAt: new Date().toISOString() },
    })
    .returning()
    .get();
}
