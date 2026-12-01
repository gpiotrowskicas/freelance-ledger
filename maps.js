// Google Maps Platform: address suggestions (Places API New) and driving distance (Routes API).
import { MAPS_API_KEY } from './config.js';
let session = null;
export const enabled = () => !!MAPS_API_KEY;

export async function suggest(input) {
  if (!MAPS_API_KEY || input.trim().length < 3) return [];
  session ||= crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  const r = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': MAPS_API_KEY },
    body: JSON.stringify({ input, sessionToken: session, includedRegionCodes: ['us'] }),
  });
  if (!r.ok) throw new Error(`Address search failed (${r.status})`);
  const j = await r.json();
  return (j.suggestions || []).map(s => s.placePrediction?.text?.text).filter(Boolean).slice(0, 5);
}
export const endSession = () => { session = null; };

// One-way driving distance in miles, rounded to 0.1.
export async function drivingMiles(from, to) {
  if (!MAPS_API_KEY) throw new Error('Maps is not set up yet. Enter miles by hand.');
  const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': MAPS_API_KEY, 'X-Goog-FieldMask': 'routes.distanceMeters' },
    body: JSON.stringify({ origin: { address: from }, destination: { address: to }, travelMode: 'DRIVE', units: 'IMPERIAL' }),
  });
  if (!r.ok) throw new Error(`Route lookup failed (${r.status})`);
  const m = (await r.json()).routes?.[0]?.distanceMeters;
  if (m == null) throw new Error("Couldn't find a driving route between those addresses");
  return Math.round((m / 1609.344) * 10) / 10;
}
