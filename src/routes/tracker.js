// The blank tracker for people who prefer paper or a spreadsheet. It is generated on
// every request from the live settings and active activities, so it never goes stale.

import { fileResponse } from '../http.js';
import { renderTrackerPdf } from '../lib/pdf-tracker.js';
import { buildTrackerModel, trackerFileName } from '../lib/tracker.js';
import { renderTrackerXlsx } from '../lib/xlsx-tracker.js';
import { parseSettings, settingsQuery } from '../settings.js';
import { activeActivitiesQuery } from '../store.js';

const PDF_TYPE = 'application/pdf';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function trackerResponse(ctx, render, contentType, extension) {
  const [settingsResult, activitiesResult] = await ctx.db.batch([settingsQuery(ctx.db), activeActivitiesQuery(ctx.db)]);
  const settings = parseSettings(settingsResult.results);
  const model = buildTrackerModel({
    title: settings.title,
    subtitle: settings.subtitle,
    startDate: settings.start_date,
    endDate: settings.end_date,
    activities: activitiesResult.results.map(({ tier, label, points }) => ({ tier, label, points })),
    origin: ctx.url.origin,
  });
  return fileResponse(render(model), contentType, trackerFileName(settings.title, settings.subtitle, extension));
}

export function getTrackerPdf(ctx) {
  return trackerResponse(ctx, renderTrackerPdf, PDF_TYPE, 'pdf');
}

export function getTrackerXlsx(ctx) {
  return trackerResponse(ctx, renderTrackerXlsx, XLSX_TYPE, 'xlsx');
}
