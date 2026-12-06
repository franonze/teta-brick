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
});
