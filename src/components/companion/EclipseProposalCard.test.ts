import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FreightBooking } from "../../lib/api";
import type { AgentProposal } from "../../lib/agentApi";
import { CompanionAvatar } from "./CompanionAvatar";
import { EclipseDeepVerifyButton } from "./EclipseDeepVerifyButton";
import { EclipseFreightRatesBox } from "./EclipseFreightRatesBox";
import { EclipseMsrpCheckBox } from "./EclipseMsrpCheckBox";
import { EclipsePodHarvesterBox } from "./EclipsePodHarvesterBox";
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

  it("keeps EclipsePodHarvesterBox completely hidden while dark-launched off", () => {
    const dummyBooking = {
      id: "fb_999999",
      load_number: "LD-0099",
      status: "booked",
    } as unknown as FreightBooking;
    const html = renderToStaticMarkup(
      React.createElement(EclipsePodHarvesterBox, { booking: dummyBooking }),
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

  it("renders confirm_facebook_lot_post proposal card", () => {
    const fbProposal: AgentProposal = {
      id: "prop-fb-1",
      action_kind: "confirm_facebook_lot_post",
      title: "Post Lot 22 to Facebook",
      summary: "Ready for Marketplace & 2 wholesale groups",
      status: "pending",
      created_at: "2026-12-24T12:00:00Z",
      payload: {
        lot_ids: ["lot-22"],
        lot_names: ["Nike Apparel Pallet"],
        targets: ["Liquidation Wholesale USA", "Closeout Pallets"],
        include_marketplace: true,
        message_preview: "500 units brand-new Nike apparel — DM for manifest",
        photo_count: 6,
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(EclipseProposalCard, {
        proposal: fbProposal,
        resolving: false,
        onApprove: () => {},
        onDismiss: () => {},
      }),
    );
    expect(html).toContain("Marketplace");
    expect(html).toContain("Liquidation Wholesale USA");
    expect(html).toContain("Nike Apparel Pallet");
    expect(html).toContain("6 photos");
    expect(html).toContain("Approve &amp; Post to Facebook");
  });

  it("renders sync_whatsapp_contacts proposal card", () => {
    const waSyncProposal: AgentProposal = {
      id: "prop-wa-sync-1",
      action_kind: "sync_whatsapp_contacts",
      title: "WhatsApp Client Contact Sync",
      summary: "Matched 4 client threads",
      status: "pending",
      created_at: "2026-12-24T12:00:00Z",
      payload: {
        matched_clients_count: 4,
        buying_signals_count: 2,
        updates: [
          {
            client_id: "c-1",
            client_name: "Apex Wholesale",
            phone: "+15551234567",
            last_message_at: "2026-12-24T10:15:00Z",
            snippet: "Send me any Nike footwear lots this week",
            signal: "Buying footwear",
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(EclipseProposalCard, {
        proposal: waSyncProposal,
        resolving: false,
        onApprove: () => {},
        onDismiss: () => {},
      }),
    );
    expect(html).toContain("4 matched clients");
    expect(html).toContain("2 buying signals");
    expect(html).toContain("Apex Wholesale");
    expect(html).toContain("Buying footwear");
    expect(html).toContain("Sync WhatsApp Contacts");
  });

  it("renders import_scouted_deals proposal card with matched past buyers", () => {
    const scoutProposal: AgentProposal = {
      id: "prop-scout-1",
      action_kind: "import_scouted_deals",
      title: "Scouted Liquidation Deals",
      summary: "Found 2 buyer-matched truckloads",
      status: "pending",
      created_at: "2026-12-24T12:00:00Z",
      payload: {
        source_count: 3,
        deal_count: 1,
        deals: [
          {
            title: "Adidas Running Shoes Truckload",
            asking_price: 18500,
            quantity: 1200,
            source_url: "https://liquidation.example/lot-901",
            matched_buyers: ["Buyer A", "Buyer B"],
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(EclipseProposalCard, {
        proposal: scoutProposal,
        resolving: false,
        onApprove: () => {},
        onDismiss: () => {},
      }),
    );
    expect(html).toContain("3 sources");
    expect(html).toContain("1 deal matched");
    expect(html).toContain("Adidas Running Shoes Truckload");
    expect(html).toContain("$18,500");
    expect(html).toContain("Buyer A");
    expect(html).toContain("Buyer B");
    expect(html).toContain("Send Deals to Loads Inbox");
  });

  it("renders attach_carrier_pod proposal card", () => {
    const podProposal: AgentProposal = {
      id: "prop-pod-1",
      action_kind: "attach_carrier_pod",
      title: "Signed POD for LD-0099",
      summary: "Estes delivered with signed POD and invoice",
      status: "pending",
      created_at: "2026-12-24T12:00:00Z",
      payload: {
        booking_id: "fb_999999",
        load_number: "LD-0099",
        carrier_name: "Estes Express",
        pro_number: "098-441122",
        tracking_status: "Delivered",
        delivered_date: "2026-12-23",
        pod_file_name: "Estes_POD_LD0099.pdf",
        invoice_amount: 1140,
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(EclipseProposalCard, {
        proposal: podProposal,
        resolving: false,
        onApprove: () => {},
        onDismiss: () => {},
      }),
    );
    expect(html).toContain("LD-0099");
    expect(html).toContain("Estes Express");
    expect(html).toContain("PRO 098-441122");
    expect(html).toContain("Delivered");
    expect(html).toContain("Estes_POD_LD0099.pdf");
    expect(html).toContain("$1,140");
    expect(html).toContain("Attach POD to Load");
  });
});
