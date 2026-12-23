"use client";

import type { ComponentProps } from "react";

/**
 * A filter or sort dropdown that applies as soon as it changes. It submits its own
 * GET form, so the search text and the other dropdown travel with it and the
 * resulting URL stays shareable. Without JavaScript the form's search button still works.
 */
export default function AutoSubmitSelect(props: Omit<ComponentProps<"select">, "onChange">) {
  return <select {...props} onChange={(event) => event.currentTarget.form?.requestSubmit()} />;
}
