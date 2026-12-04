/**
 * Shared latitude/longitude coordinate parsing & formatting helpers
 * used across courtsConfig, groupsConfig, and weather.
 */

function isValidLatLon(lat, lon) {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function roundCoord(val) {
  return Number(Number(val).toFixed(5));
}

function formatLatLon(lat, lon) {
  if (!isValidLatLon(lat, lon)) return null;
  return `${roundCoord(lat)}, ${roundCoord(lon)}`;
}

function parseCoordPairString(raw, { requireStrongCoordSignal = false } = {}) {
  const s = String(raw || '').trim();
  if (!s) return null;

  const pairRegex = /^([NSEW])?\s*([-+]?\d+(?:\.\d+)?)\s*[°º]?\s*([NSEW])?\s*(?:([,;])\s*|(\s+))\s*([NSEW])?\s*([-+]?\d+(?:\.\d+)?)\s*[°º]?\s*([NSEW])?$/i;
  const m = s.match(pairRegex);
  if (!m) return null;

  const pre1 = m[1] || '';
  const numStr1 = m[2];
  const post1 = m[3] || '';
  const hasCommaSep = Boolean(m[4]);
  const pre2 = m[6] || '';
  const numStr2 = m[7];
  const post2 = m[8] || '';

  if ((pre1 && post1) || (pre2 && post2)) return null;

  const dir1 = (pre1 || post1 || '').toUpperCase();
  const dir2 = (pre2 || post2 || '').toUpperCase();

  const applyDir = (numStr, dir) => {
    const n = parseFloat(numStr);
    if (!Number.isFinite(n)) return null;
    if (dir === 'S' || dir === 'W') {
      if (n < 0) return null;
      return -Math.abs(n);
    }
    if (dir === 'N' || dir === 'E') {
      if (n < 0) return null;
      return Math.abs(n);
    }
    return n;
  };

  const val1 = applyDir(numStr1, dir1);
  const val2 = applyDir(numStr2, dir2);
  if (val1 === null || val2 === null) return null;

  let lat;
  let lon;
  const isLatDir = (d) => d === 'N' || d === 'S';
  const isLonDir = (d) => d === 'E' || d === 'W';

  if (dir1 || dir2) {
    if (isLonDir(dir1) && isLatDir(dir2)) {
      lat = val2;
      lon = val1;
    } else if ((isLatDir(dir1) || !dir1) && (isLonDir(dir2) || !dir2) && !(isLonDir(dir1) || isLatDir(dir2))) {
      lat = val1;
      lon = val2;
    } else {
      return null;
    }
  } else {
    lat = val1;
    lon = val2;
  }

  if (!isValidLatLon(lat, lon)) return null;

  const hasDecimal = numStr1.includes('.') || numStr2.includes('.');
  const hasDegOrHemi = Boolean(dir1 || dir2 || /[°º]/.test(s));
  if (requireStrongCoordSignal) {
    if (!hasDecimal && !hasDegOrHemi) return null;
  } else if (!hasCommaSep && !hasDecimal && !hasDegOrHemi) {
    return null;
  }

  return {
    latitude: roundCoord(lat),
    longitude: roundCoord(lon),
    label: null,
    timezone: null
  };
}

/**
 * Parses latitude/longitude from strings, arrays ([lat, lon]), or objects
 * ({ latitude, longitude }, { lat, lon }, { lat, lng }, { coordinates }, etc.).
 */
function parseLatLon(input) {
  if (input === null || input === undefined) return null;

  if (Array.isArray(input)) {
    if (input.length < 2) return null;
    const lat = Number(input[0]);
    const lon = Number(input[1]);
    if (!isValidLatLon(lat, lon)) return null;
    return {
      latitude: roundCoord(lat),
      longitude: roundCoord(lon),
      label: null,
      timezone: null
    };
  }

  if (typeof input === 'object') {
    const label = typeof input.weatherLabel === 'string' && input.weatherLabel.trim()
      ? input.weatherLabel.trim()
      : (typeof input.label === 'string' && input.label.trim()
        ? input.label.trim()
        : (typeof input.description === 'string' && input.description.trim()
          ? input.description.trim()
          : (typeof input.name === 'string' && input.name.trim() ? input.name.trim() : null)));
    const timezone = typeof input.timezone === 'string' && input.timezone.trim()
      ? input.timezone.trim()
      : null;

    if (input.coordinates !== undefined || input.coords !== undefined) {
      const nested = parseLatLon(input.coordinates !== undefined ? input.coordinates : input.coords);
      if (nested) {
        return {
          ...nested,
          label: nested.label || label,
          timezone: nested.timezone || timezone
        };
      }
    }

    const rawLat = input.weatherLat ?? input.weatherLatitude ?? input.latitude ?? input.lat;
    const rawLon = input.weatherLon ?? input.weatherLng ?? input.weatherLongitude ?? input.longitude ?? input.lon ?? input.lng;
    if (
      rawLat !== undefined && rawLat !== null && rawLat !== '' &&
      rawLon !== undefined && rawLon !== null && rawLon !== ''
    ) {
      const lat = Number(rawLat);
      const lon = Number(rawLon);
      if (isValidLatLon(lat, lon)) {
        return {
          latitude: roundCoord(lat),
          longitude: roundCoord(lon),
          label,
          timezone
        };
      }
    }

    const rawLoc = input.location;
    if (rawLoc !== undefined && rawLoc !== null && rawLoc !== input) {
      const nestedLoc = parseLatLon(rawLoc);
      if (nestedLoc) {
        return {
          ...nestedLoc,
          label: nestedLoc.label || label,
          timezone: nestedLoc.timezone || timezone
        };
      }
    }

    return null;
  }

  if (typeof input !== 'string') return null;
  const cleaned = input.trim().replace(/^[,\s]+|[,\s]+$/g, '');
  if (!cleaned) return null;

  // Labeled format: e.g. "SCVCC (37.2654, -122.0230)"
  const labeledMatch = cleaned.match(/^(.+?)\s*\(\s*([^()]+)\s*\)$/);
  if (labeledMatch) {
    const innerCoords = parseCoordPairString(labeledMatch[2], { requireStrongCoordSignal: true });
    if (innerCoords) {
      return {
        ...innerCoords,
        label: labeledMatch[1].trim() || null
      };
    }
  }

  return parseCoordPairString(cleaned, { requireStrongCoordSignal: false });
}

/**
 * Extracts a normalized weather location string from a group or court config object.
 * Supports city strings ("San Jose, CA"), coordinate strings ("37.2654, -122.0230"),
 * and coordinate fields (latitude/longitude, lat/lon, coordinates, weatherLat/weatherLon).
 */
function extractWeatherLocationFromObject(obj, { defaultCoordLabel = null } = {}) {
  if (!obj || typeof obj !== 'object') return null;

  const explicitLabel = typeof obj.weatherLabel === 'string' && obj.weatherLabel.trim()
    ? obj.weatherLabel.trim()
    : (typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : null);
  const fallbackLabel = typeof defaultCoordLabel === 'string' && defaultCoordLabel.trim()
    ? defaultCoordLabel.trim()
    : null;
  const coordLabel = explicitLabel || fallbackLabel;

  const formatWithLabel = (coords, preferredLabel) => {
    const coordStr = formatLatLon(coords.latitude, coords.longitude);
    if (!coordStr) return null;
    const lbl = coords.label || preferredLabel;
    return lbl ? `${lbl} (${coordStr})` : coordStr;
  };

  // 1. Check explicit location property
  const rawLoc = obj.location;
  if (typeof rawLoc === 'string' && rawLoc.trim()) {
    const trimmed = rawLoc.trim();
    const coords = parseLatLon(trimmed);
    if (coords) {
      return formatWithLabel(coords, coordLabel);
    }
    return trimmed;
  }
  if (rawLoc && typeof rawLoc === 'object') {
    const coords = parseLatLon(rawLoc);
    if (coords) {
      return formatWithLabel(coords, coordLabel);
    }
  }

  // 2. Check separate coordinate properties (latitude/longitude, lat/lon, coordinates, weatherCoordinates)
  const coords = parseLatLon({
    coordinates: obj.weatherCoordinates !== undefined ? obj.weatherCoordinates : (obj.coordinates !== undefined ? obj.coordinates : obj.coords),
    weatherLat: obj.weatherLat ?? obj.weatherLatitude,
    weatherLon: obj.weatherLon ?? obj.weatherLng ?? obj.weatherLongitude,
    latitude: obj.latitude ?? obj.lat,
    longitude: obj.longitude ?? obj.lon ?? obj.lng
  });
  if (coords) {
    return formatWithLabel(coords, coordLabel);
  }

  return null;
}

module.exports = {
  isValidLatLon,
  roundCoord,
  formatLatLon,
  parseLatLon,
  extractWeatherLocationFromObject
};
