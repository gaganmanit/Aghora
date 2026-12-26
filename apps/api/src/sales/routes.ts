import type { FastifyInstance } from 'fastify';
import { constructionAgreementRoutes } from './agreements.js';
import { bookingRoutes } from './bookings.js';
import { bookingDateRoutes } from './bookingDates.js';
import { bookingCreditRoutes } from './credits.js';
import { salesCreditNoteRoutes } from './creditNotes.js';
import { commissionRoutes } from './commissions.js';
import { bookingExtraRoutes } from './extras.js';
import { finalAccountRoutes } from './finalAccount.js';
import { clientTdsRoutes } from './clientTds.js';
import { wipRoutes } from './wip.js';
import { followUpQueueRoutes } from './followUpQueue.js';
import { leadRoutes } from './leads.js';
import { websiteEnquiryRoutes } from './websiteEnquiry.js';
import { partnerRoutes } from './partners.js';
import { projectSetupRoutes } from './projectSetup.js';
import { quotationRoutes } from './quotations.js';
import { bookingChoiceRoutes } from './choices.js';
import { afterJobRoutes } from './afterJob.js';
import { passThroughRoutes } from './passThrough.js';
import { chequeRoutes } from './cheques.js';
import { collectionNoteRoutes } from './collectionNotes.js';
import { demandShareRoutes } from './demandShare.js';
import { readyToDemandRoutes } from './readyToDemand.js';
import { receivableRoutes } from './receivables.js';
import { salesSummaryRoutes } from './summary.js';
import { tierRoutes } from './tiers.js';
import { tradeRateRoutes } from './tradeRates.js';
import { unitRoutes } from './units.js';

/** Sales: rate card, leads and follow-ups, quotations, channel partners, units, bookings, commission, receivables, KPIs. */
export async function salesRoutes(app: FastifyInstance): Promise<void> {
  await app.register(tierRoutes);
  await app.register(tradeRateRoutes);
  await app.register(leadRoutes);
  await app.register(websiteEnquiryRoutes);
  await app.register(followUpQueueRoutes);
  await app.register(partnerRoutes);
  await app.register(quotationRoutes);
  await app.register(constructionAgreementRoutes);
  await app.register(unitRoutes);
  await app.register(bookingRoutes);
  await app.register(bookingExtraRoutes);
  await app.register(bookingDateRoutes);
  await app.register(bookingCreditRoutes);
  await app.register(salesCreditNoteRoutes);
  await app.register(finalAccountRoutes);
  await app.register(clientTdsRoutes);
  await app.register(wipRoutes);
  await app.register(commissionRoutes);
  await app.register(receivableRoutes);
  await app.register(readyToDemandRoutes);
  await app.register(demandShareRoutes);
  // Pass 13, 2.4: call notes and promises on unpaid demands.
  await app.register(collectionNoteRoutes);
  // Pass 13, 2.5: cheques in hand, deposited, cleared and returned.
  await app.register(chequeRoutes);
  // Pass 13, 2.6: the ask for a referral after a job, and the leads a client sent.
  await app.register(afterJobRoutes);
  // Pass 13, 2.8: money paid for the buyer, kept out of the price.
  await app.register(passThroughRoutes);
  await app.register(bookingChoiceRoutes);
  await app.register(salesSummaryRoutes);
  await app.register(projectSetupRoutes);
}
