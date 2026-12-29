const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const dayInMs = 86400000;
function parseIsoDay(date) {
    if (!date || !isoDay.test(date))
        return NaN;
    const time = Date.parse(date);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : NaN;
}
export function cycleTimeScaleOptions(isMobile, cycle) {
    const dates = new Map(cycle?.data?.map(({ x, date }) => [x, date]));
    const peak = parseIsoDay(cycle?.peak_date);
    return {
        lockVisibleTimeRangeOnResize: true,
        minBarSpacing: 0.1,
        fixLeftEdge: isMobile,
        fixRightEdge: isMobile,
        tickMarkFormatter(day) {
            if (!isMobile)
                return `Day ${day}`;
            const recorded = dates.get(day);
            const time = peak + day * dayInMs;
            const date = recorded && Number.isFinite(parseIsoDay(recorded))
                ? recorded
                : Number.isInteger(day) && Number.isFinite(time) && Math.abs(time) <= 8.64e15
                    ? new Date(time).toISOString().slice(0, 10)
                    : null;
            return date ? date.slice(5).replace('-', '/') : `D${day}`;
        },
    };
}
