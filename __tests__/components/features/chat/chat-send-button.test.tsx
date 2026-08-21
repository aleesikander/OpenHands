import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ChatSendButton } from "#/components/features/chat/chat-send-button";
import { I18nKey } from "#/i18n/declaration";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key === I18nKey.CHAT_INTERFACE$TOOLTIP_SEND_MESSAGE
        ? "Send message"
        : key,
  }),
}));

describe("ChatSendButton", () => {
  it("has an accessible name and submits when enabled", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <ChatSendButton
        buttonClassName=""
        handleSubmit={handleSubmit}
        disabled={false}
      />,
    );

    const button = screen.getByRole("button", { name: "Send message" });
    expect(button).toHaveAttribute("data-testid", "submit-button");

    await user.click(button);
    expect(handleSubmit).toHaveBeenCalledOnce();
  });

  it("preserves disabled behavior", async () => {
    const user = userEvent.setup();
    const handleSubmit = vi.fn();

    render(
      <ChatSendButton
        buttonClassName=""
        handleSubmit={handleSubmit}
        disabled
      />,
    );

    const button = screen.getByRole("button", { name: "Send message" });
    expect(button).toBeDisabled();

    await user.click(button);
    expect(handleSubmit).not.toHaveBeenCalled();
  });
});
