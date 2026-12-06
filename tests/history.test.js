const { setupDOM } = require('./test-utils');

describe('History & Persistance', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    setupDOM();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('registering a session saves to history and clears active UI', () => {
    const btnDiaper = document.getElementById('btn-diaper');
    const btnRegistrar = document.getElementById('btn-registrar');

    // Add a diaper to the session (bypasses the Date.now() timer issues in JSDOM)
    btnDiaper.click(); 
    
    // Register
    btnRegistrar.click();
    
    // Should save to local storage
    const history = JSON.parse(window.localStorage.getItem('babyLogHistory'));
    expect(history.length).toBe(1);
    expect(history[0].diapers).toBeTruthy();
  });

  test('merging sessions within time window', () => {
    const btnDiaper = document.getElementById('btn-diaper');
    const btnRegistrar = document.getElementById('btn-registrar');
    const mergeModal = document.getElementById('merge-modal');
    const btnMergeConfirm = document.getElementById('merge-confirm');
    
    // FIRST SESSION
    btnDiaper.click(); 
    btnRegistrar.click(); // save first session
    
    let history = JSON.parse(window.localStorage.getItem('babyLogHistory'));
    expect(history.length).toBe(1);
    expect(history[0].diapers).toBeTruthy();

    // SECOND SESSION
    jest.advanceTimersByTime(60000); // Advance 1 minute to avoid diaper overlap
    btnDiaper.click(); 
    btnRegistrar.click(); 
    
    // Merge modal should be active (since they are within 30 mins)
    expect(mergeModal.classList.contains('active')).toBe(true);
    
    // Click confirm
    btnMergeConfirm.click();
    
    history = JSON.parse(window.localStorage.getItem('babyLogHistory'));
    expect(history.length).toBe(1); // Still 1 item (merged)
  });

  test('renders today header with today label and date on separate lines', () => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);

    const mockHistory = [
      { date: today.toISOString(), diapers: { time: '10:00', note: '' } },
      { date: yesterday.toISOString(), diapers: { time: '09:00', note: '' } }
    ];
    window.localStorage.setItem('babyLogHistory', JSON.stringify(mockHistory));

    document.querySelector('.nav-item[data-target="view-historial"]').click();

    const dateLabels = document.querySelectorAll('.daily-group .daily-date-label');
    expect(dateLabels.length).toBe(2);

    // Today has two stacked spans: "Hoy" and the formatted date
    const todaySpans = dateLabels[0].querySelectorAll('span');
    expect(todaySpans.length).toBe(2);
    expect(todaySpans[0].textContent).toBe('Hoy');
    expect(todaySpans[1].textContent).toBe(today.toLocaleDateString('es', { month: 'short', day: 'numeric' }));

    // Yesterday stays on a single line
    expect(dateLabels[1].querySelectorAll('span').length).toBe(0);
    expect(dateLabels[1].textContent).toBe(yesterday.toLocaleDateString('es', { month: 'short', day: 'numeric' }));
  });

  test('saves breasts from different days into separate history entries on their real dates', () => {
    const day1 = new Date(2026, 11, 5, 15, 0, 0, 0); // Dec 5, 15:00
    jest.setSystemTime(day1);

    const btnLeft = document.getElementById('btn-left');
    const btnRight = document.getElementById('btn-right');
    const btnRegistrar = document.getElementById('btn-registrar');

    // Start left breast on Dec 5 and let it hit max (59 min) and auto-pause
    btnLeft.click();
    jest.advanceTimersByTime(60 * 60 * 1000); // 60 mins -> stops at 59:00
    expect(document.getElementById('time-left').textContent).toBe('59:00');
    expect(document.getElementById('hour-left').textContent).toBe('15:00');

    // Next day: Dec 6 at 10:00, start right breast for 10 mins
    const day2 = new Date(2026, 11, 6, 10, 0, 0, 0);
    jest.setSystemTime(day2);

    btnRight.click();
    jest.advanceTimersByTime(10 * 60 * 1000); // 10 mins
    btnRight.click(); // pause

    // Register both
    btnRegistrar.click();

    const history = JSON.parse(window.localStorage.getItem('babyLogHistory'));
    expect(history.length).toBe(2);

    const d0 = new Date(history[0].date);
    const d1 = new Date(history[1].date);

    // First entry (chronological): Dec 5 left breast
    expect(d0.getFullYear()).toBe(2026);
    expect(d0.getMonth()).toBe(11);
    expect(d0.getDate()).toBe(5);
    expect(history[0].left).toMatchObject({ startTime: '15:00', durationSeconds: 59 * 60 });
    expect(history[0].right).toBeUndefined();

    // Second entry: Dec 6 right breast
    expect(d1.getFullYear()).toBe(2026);
    expect(d1.getMonth()).toBe(11);
    expect(d1.getDate()).toBe(6);
    expect(history[1].right).toMatchObject({ startTime: '10:00', durationSeconds: 10 * 60 });
    expect(history[1].left).toBeUndefined();
  });

  test('preserves each breast start date across swap and state reload', () => {
    const day1 = new Date(2026, 11, 5, 18, 0, 0, 0); // Dec 5, 18:00
    jest.setSystemTime(day1);

    document.getElementById('btn-left').click();
    jest.advanceTimersByTime(60 * 1000); // 1 min
    document.getElementById('btn-left').click(); // pause

    // Next day: Dec 6, 09:00
    const day2 = new Date(2026, 11, 6, 9, 0, 0, 0);
    jest.setSystemTime(day2);

    // Verify saved state persists leftStartDate
    const savedState = JSON.parse(window.localStorage.getItem('babyLogCurrentState'));
    expect(savedState.leftStartDate).toBe('2026-12-05');

    document.getElementById('btn-right').click();
    jest.advanceTimersByTime(5 * 60 * 1000); // 5 mins
    document.getElementById('btn-right').click(); // pause

    // Swap breasts: now right has Dec 5 (18:00), left has Dec 6 (09:00)
    document.getElementById('btn-swap').click();
    document.getElementById('btn-registrar').click();

    const history = JSON.parse(window.localStorage.getItem('babyLogHistory'));
    expect(history.length).toBe(2);

    const d0 = new Date(history[0].date);
    const d1 = new Date(history[1].date);

    expect(d0.getDate()).toBe(5);
    expect(history[0].right).toMatchObject({ startTime: '18:00', durationSeconds: 60 });
    expect(history[0].left).toBeUndefined();

    expect(d1.getDate()).toBe(6);
    expect(history[1].left).toMatchObject({ startTime: '09:00', durationSeconds: 5 * 60 });
    expect(history[1].right).toBeUndefined();
  });
});
