import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { Star } from "lucide-react";
import { toast } from "sonner";
import { cn } from "~/lib/utils";

const STAR_VALUES = [1, 2, 3, 4, 5];

export function CourseRatingSummary({
  average,
  count,
  className,
}: {
  average: number | null;
  count: number;
  className?: string;
}) {
  if (average === null) {
    return (
      <span className={cn("flex items-center gap-1", className)}>
        <Star className="size-4" aria-hidden="true" />
        No ratings yet
      </span>
    );
  }

  const label = average.toFixed(1);

  return (
    <span className={cn("flex items-center gap-1", className)}>
      <Star
        className="size-4 fill-amber-400 text-amber-400"
        aria-hidden="true"
      />
      <span aria-hidden="true">
        <span className="font-medium text-foreground">{label}</span> ({count})
      </span>
      <span className="sr-only">
        Rated {label} out of 5 from {count} {count === 1 ? "rating" : "ratings"}
      </span>
    </span>
  );
}

/** Submits a "rate-course" intent to the current route's action. */
export function CourseRatingPicker({
  userRating,
}: {
  userRating: number | null;
}) {
  const fetcher = useFetcher();
  const [hoveredRating, setHoveredRating] = useState<number | null>(null);
  const isSubmitting = fetcher.state !== "idle";

  // Show the chosen star immediately while the save is in flight
  const pendingRating = fetcher.formData?.get("rating");
  const rating = pendingRating ? Number(pendingRating) : (userRating ?? 0);
  const highlighted = hoveredRating ?? rating;

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.success) {
      toast.success("Thanks for rating this course!");
    }
    if (fetcher.state === "idle" && fetcher.data?.error) {
      toast.error(fetcher.data.error);
    }
  }, [fetcher.state, fetcher.data]);

  function handleRate(value: number) {
    if (isSubmitting || value === userRating) return;
    fetcher.submit(
      { intent: "rate-course", rating: String(value) },
      { method: "post" }
    );
  }

  return (
    <div className="border-t pt-4">
      <p id="course-rating-label" className="mb-1 text-sm font-medium">
        {rating ? "Your rating" : "Rate this course"}
      </p>
      <div
        role="group"
        aria-labelledby="course-rating-label"
        className="-ml-1 flex w-fit"
        onMouseLeave={() => setHoveredRating(null)}
      >
        {STAR_VALUES.map((value) => (
          <button
            key={value}
            type="button"
            aria-label={`${value} ${value === 1 ? "star" : "stars"}`}
            aria-pressed={value === rating}
            aria-disabled={isSubmitting}
            onMouseEnter={() => setHoveredRating(value)}
            onClick={() => handleRate(value)}
            className="cursor-pointer rounded-sm p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Star
              className={cn(
                "size-6 transition-colors",
                value <= highlighted
                  ? "fill-amber-400 text-amber-400"
                  : "text-muted-foreground"
              )}
            />
          </button>
        ))}
      </div>
    </div>
  );
}
