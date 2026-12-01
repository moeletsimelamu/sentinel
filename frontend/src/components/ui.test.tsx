import { render, screen } from "@testing-library/react";

import { ApiError } from "../api/client";
import { ContributionBars, ErrorNotice, humanize, SeverityBadge } from "./ui";

describe("SeverityBadge", () => {
  it("names the severity in text, not colour alone", () => {
    render(<SeverityBadge level="high" />);
    expect(screen.getByText("High")).toBeInTheDocument();
  });

  it("lights one bar per severity step", () => {
    const { container } = render(<SeverityBadge level="medium" />);
    expect(container.querySelectorAll(".sev-bars i.on")).toHaveLength(2);
    expect(container.querySelectorAll(".sev-bars i")).toHaveLength(4);
  });
});

describe("ContributionBars", () => {
  const items = [
    { feature: "is_new_device_90d", value: 1, contribution: 0.42 },
    { feature: "log_amount_zar", value: 7.1, contribution: -0.21 },
  ];

  it("labels features in plain language with signed values", () => {
    render(<ContributionBars items={items} space="log-odds" />);
    expect(screen.getByText("New device")).toBeInTheDocument();
    expect(screen.getByText("Amount")).toBeInTheDocument();
    expect(screen.getByText("+0.420")).toBeInTheDocument();
    expect(screen.getByText("−0.210")).toBeInTheDocument();
  });

  it("scales the largest contribution to half the track and shows direction", () => {
    const { container } = render(<ContributionBars items={items} />);
    expect(container.querySelector<HTMLElement>(".bar .up")?.style.width).toBe("50%");
    expect(container.querySelector<HTMLElement>(".bar .down")?.style.width).toBe("25%");
  });

  it("states that contributions are not proof", () => {
    render(<ContributionBars items={items} space="log-odds" />);
    expect(screen.getByText(/not proof of anything/)).toBeInTheDocument();
  });

  it("explains when there is no model explanation", () => {
    render(<ContributionBars items={[]} />);
    expect(screen.getByText(/No model explanation/)).toBeInTheDocument();
  });
});

describe("ErrorNotice", () => {
  it("turns a stale-version conflict into guidance", () => {
    render(<ErrorNotice error={new ApiError(409, "stale_version", "Version mismatch")} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Someone else changed this item/);
  });

  it("shows the API message for other errors", () => {
    render(<ErrorNotice error={new ApiError(422, "validation_failed", "Note is too short")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Note is too short");
  });

  it("renders nothing without an error", () => {
    const { container } = render(<ErrorNotice error={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

it("humanize uses sentence case", () => {
  expect(humanize("pending_review")).toBe("Pending review");
});
