import { startTransition, type FormEvent } from "react";

/**
 * onSubmit handler that runs a form action without React 19's automatic form reset.
 *
 * A form submitted through its `action` prop is reset after the action finishes.
 * Controlled text inputs survive that reset, but selects and radio buttons return
 * to their default choice in the DOM while React state keeps the user's choice, so
 * after a server validation error the form showed (and would resubmit) a different
 * fine type or bank. Preventing the native submit and dispatching the same FormData
 * in a transition keeps every field as the user left it; `pending` and the returned
 * state work as before. Keep the `action` prop as well: without JavaScript the
 * browser still posts the form through it.
 */
export function submitWithoutReset(action: (formData: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Include the clicked submit button (for example name="outcome"), as a native submit would.
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const formData = new FormData(event.currentTarget, submitter);
    startTransition(() => action(formData));
  };
}
