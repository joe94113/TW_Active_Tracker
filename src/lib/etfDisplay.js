export function getEtfDetailAvailability(item) {
  return item?.detailAvailability ?? (item?.trackingStatus === '已串接' ? 'full' : 'market');
}

export function getEtfAvailabilityLabel(item) {
  const availability = getEtfDetailAvailability(item);

  if (availability === 'full') {
    return item?.stale ? '沿用上次資料' : '持股與行情';
  }

  if (availability === 'market') {
    return '行情圖表';
  }

  return '整理中';
}

export function getEtfAvailabilityNote(item) {
  const availability = getEtfDetailAvailability(item);

  if (availability === 'full') {
    return item?.stale ? '本次未能取得新持股，請留意上方揭露日期。' : '持股異動以兩次收錄的揭露日計算。';
  }

  if (availability === 'market') {
    return '目前先提供行情與技術面，成分股與異動整理中。';
  }

  return '更多資料整理中，稍後會陸續補齊。';
}
