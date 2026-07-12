function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function validateLocation(lat, lon, accuracy, centerLat, centerLon, maxRadius, minAccuracy) {
  const errors = [];

  if (lat === undefined || lon === undefined) {
    errors.push({ code: 'GPS-001', message: 'Koordinat GPS tidak tersedia' });
    return { valid: false, errors, distance: null };
  }

  if (accuracy > (minAccuracy ?? 20)) {
    errors.push({ code: 'GPS-003', message: `Akurasi GPS rendah (${accuracy.toFixed(1)}m). Minimal ${minAccuracy ?? 20}m.` });
  }

  const distance = calculateDistance(lat, lon, centerLat, centerLon);

  if (distance > maxRadius) {
    errors.push({
      code: 'GPS-002',
      message: `Anda berada di luar area geofence (${distance.toFixed(1)}m > ${maxRadius}m)`
    });
  }

  return { valid: errors.length === 0, errors, distance: Math.round(distance * 10) / 10 };
}

function isInsideGeofence(lat, lon, centerLat, centerLon, radius) {
  const distance = calculateDistance(lat, lon, centerLat, centerLon);
  return { inside: distance <= radius, distance: Math.round(distance * 10) / 10 };
}

module.exports = { calculateDistance, validateLocation, isInsideGeofence };
