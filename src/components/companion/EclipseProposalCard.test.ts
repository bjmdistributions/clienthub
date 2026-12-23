import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FreightBooking } from "../../lib/api";
import type { AgentProposal } from "../../lib/agentApi";
import { CompanionAvatar } from "./CompanionAvatar";
import { EclipseDeepVerifyButton } from "./EclipseDeepVerifyButton";
import { EclipseFreightRatesBox } from "./EclipseFreightRatesBox";
import { EclipseMsrpCheckBox } from "./EclipseMsrpCheckBox";
import { EclipseProposalCard } from "./EclipseProposalCard";

describe("Eclipse NOCA companion upgrades", () => {
  it("renders working mood on CompanionAvatar", () => {
    const html = renderToStaticMarkup(
      React.createElement(CompanionAvatar, {
        mood: "working",
        statusLabel: "Checking 3 freight portals...",
        interactive: false,
      }),
    );
    expect(html).toContain('data-mood="working"');
    expect(html).toContain("Checking 3 freight portals...");
  });

  it("blocks approval when an observation-bound proposal is stale", () => {
    const staleProposal: AgentProposal = {
      id: "prop-stale-1",
      action_kind: "confirm_whatsapp_send",
      title: "Send Lot 14 on WhatsApp",
      summary: "Stage photos and manifest to VIP Buyers",
      status: "pending",
      stale: true,
      created_at: "2026-12-23T15:00:00Z",
      payload: {
        lot_ids: ["lot-14"],
        lot_names: ["Lot 14 Footwear"],
        recipients: ["VIP Buyers"],
        photo_count: 4,
        has_manifest: true,
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(EclipseProposalCard, {
        proposal: staleProposal,
        resolving: false,
        onApprove: () => {},
        onDismiss: () => {},
      }),
    );
    expect(html).toContain("Outdated");
    expect(html).toContain("The underlying record changed after Eclipse prepared this card.");
    expect(html).not.toContain("Approve &amp; Send on WhatsApp");
  });

  it("renders multi-portal freight rate options and proof artifacts", () => {
    const freightProposal: AgentProposal = {
      id: "prop-freight-1",
      action_kind: "apply_freight_portal_rate",
      title: "Portal rates for LD-0048",
      summary: "Pulled 2 carrier portal quotes",
      status: "pending",
      created_at: "2026-12-23T15:00:00Z",
      artifacts: [
        {
          label: "Estes Portal Quote",
          kind: "image/png",
          data_url: "data:image/png;base64,iVBORw0KGgo=",
        },
      ],
      payload: {
        booking_id: "fb_123456",
        load_number: "LD-0048",
        lane: "Dallas, TX to Atlanta, GA",
        rates: [
          {
            portal_name: "Estes MyEstes",
            carrier_name: "Estes Express",
            rate_dollars: 1140,
            transit_days: 3,
            quote_ref: "EST-9981",
          },
          {
            portal_name: "R+L Portal",
            carrier_name: "R+L Carriers",
            rate_dollars: 1215,
            transit_days: 2,
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(EclipseProposalCard, {
        proposal: freightProposal,
        resolving: false,
        onApprove: () => {},
        onDismiss: () => {},
      }),
    );
    expect(html).toContain("Estes Express");
    expect(html).toContain("R+L Carriers");
    expect(html).toContain("Estes Portal Quote");
    expect(html).toContain("Use $1,140 Quote");
  });

  it("keeps EclipseFreightRatesBox completely hidden while dark-launched off", () => {
    const dummyBooking = {
      id: "fb_123456",
      load_number: "LD-0048",
      status: "quote",
    } as unknown as FreightBooking;
    const html = renderToStaticMarkup(
      React.createElement(EclipseFreightRatesBox, { booking: dummyBooking }),
    );
    expect(html).toBe("");
  });

  it("renders EclipseMsrpCheckBox when candidate items exist and hides when empty", () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(EclipseMsrpCheckBox, {
        targetLabel: "Empty Manifest",
        items: [],
      }),
    );
    expect(emptyHtml).toBe("");

    const filledHtml = renderToStaticMarkup(
      React.createElement(EclipseMsrpCheckBox, {
        targetId: "manifest-1",
        targetLabel: "Spring Footwear",
        items: [
          {
            title: "Nike Air Max 90",
            brand: "Nike",
            qty: 10,
            msrp: 130,
          },
        ],
      }),
    );
    expect(filledHtml).toContain("Eclipse: Check Real MSRPs");
  });

  it("renders EclipseDeepVerifyButton for noemail and bounced modes", () => {
    const noEmailHtml = renderToStaticMarkup(
      React.createElement(EclipseDeepVerifyButton, {
        mode: "noemail",
        limit: 25,
      }),
    );
    expect(noEmailHtml).toContain("Eclipse: Deep-Verify Websites");

    const bouncedHtml = renderToStaticMarkup(
      React.createElement(EclipseDeepVerifyButton, {
        mode: "bounced",
      }),
    );
    expect(bouncedHtml).toContain("Eclipse: Deep-Verify Websites");
  });
});
