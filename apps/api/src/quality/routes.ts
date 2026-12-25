import type { FastifyInstance } from 'fastify';
import { billingStageRoutes } from './billingStages.js';
import { cubeRoutes } from './cubes.js';
import { defectRoutes } from './defects.js';
import './escalationSources.js';
import { qualityGateRoutes } from './gate.js';
import { handoverRoutes } from './handovers.js';
import { worksHandoverRoutes } from './worksHandover.js';
import { inspectionPlanRoutes } from './inspectionPlan.js';
import { placeRoutes } from './places.js';
import { qaInspectionRoutes } from './inspections.js';
import { qualitySummaryRoutes } from './summary.js';
import { qaTemplateRoutes } from './templates.js';
import { warrantyRoutes } from './warranties.js';

/** Quality (M11), snags, handover, DLP and warranties. */
export async function qualityRoutes(app: FastifyInstance): Promise<void> {
  await app.register(qaTemplateRoutes);
  await app.register(qaInspectionRoutes);
  await app.register(qualityGateRoutes);
  await app.register(defectRoutes);
  await app.register(handoverRoutes);
  // Pass 12, 3.11: a works job's completion note.
  await app.register(worksHandoverRoutes);
  await app.register(warrantyRoutes);
  await app.register(qualitySummaryRoutes);
  await app.register(billingStageRoutes);
  await app.register(cubeRoutes);
  await app.register(placeRoutes);
  await app.register(inspectionPlanRoutes);
}
