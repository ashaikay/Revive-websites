/**
 * Premium Web Design Studio - Main JavaScript
 * Handles: Navigation, Animations, Form Validation, FAQ Accordion
 */

// =============================================
// DOM READY
// =============================================

document.addEventListener('DOMContentLoaded', () => {
  initNavigation();
  initScrollReveal();
  initFAQAccordion();
  initQuoteForm();
  initSmoothScroll();
  initVideoPlayer();
});

// =============================================
// NAVIGATION
// =============================================

function initNavigation() {
  const navbar = document.querySelector('.navbar');
  const navToggle = document.querySelector('.nav-toggle');
  const navMenu = document.querySelector('.nav-menu');
  const mobileOverlay = document.querySelector('.mobile-overlay');
  const navLinks = document.querySelectorAll('.nav-menu a');

  // Scroll effect for navbar
  let lastScroll = 0;
  
  window.addEventListener('scroll', () => {
    const currentScroll = window.pageYOffset;
    
    // Add scrolled class when past threshold
    if (currentScroll > 50) {
      navbar.classList.add('scrolled');
    } else {
      navbar.classList.remove('scrolled');
    }
    
    lastScroll = currentScroll;
  });

  // Mobile menu toggle
  if (navToggle) {
    navToggle.addEventListener('click', () => {
      navToggle.classList.toggle('active');
      navMenu.classList.toggle('active');
      mobileOverlay?.classList.toggle('active');
      document.body.style.overflow = navMenu.classList.contains('active') ? 'hidden' : '';
    });
  }

  // Close mobile menu on overlay click
  if (mobileOverlay) {
    mobileOverlay.addEventListener('click', closeMobileMenu);
  }

  // Close mobile menu on link click
  navLinks.forEach(link => {
    link.addEventListener('click', closeMobileMenu);
  });

  function closeMobileMenu() {
    navToggle?.classList.remove('active');
    navMenu?.classList.remove('active');
    mobileOverlay?.classList.remove('active');
    document.body.style.overflow = '';
  }

  // Close on escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && navMenu?.classList.contains('active')) {
      closeMobileMenu();
    }
  });
}

// =============================================
// SCROLL REVEAL ANIMATIONS
// =============================================

function initScrollReveal() {
  const revealElements = document.querySelectorAll('.reveal, .reveal-left, .reveal-right, .reveal-scale, .stagger');
  
  const observerOptions = {
    root: null,
    rootMargin: '0px',
    threshold: 0.1
  };

  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        // Optionally unobserve after revealing
        // observer.unobserve(entry.target);
      }
    });
  }, observerOptions);

  revealElements.forEach(el => observer.observe(el));
}

// =============================================
// SMOOTH SCROLL
// =============================================

function initSmoothScroll() {
  const anchors = document.querySelectorAll('a[href^="#"]');
  
  anchors.forEach(anchor => {
    anchor.addEventListener('click', function(e) {
      const href = this.getAttribute('href');
      
      if (href === '#') return;
      
      const target = document.querySelector(href);
      
      if (target) {
        e.preventDefault();
        
        const navHeight = document.querySelector('.navbar')?.offsetHeight || 80;
        const targetPosition = target.getBoundingClientRect().top + window.pageYOffset - navHeight;
        
        window.scrollTo({
          top: targetPosition,
          behavior: 'smooth'
        });
      }
    });
  });
}

// =============================================
// FAQ ACCORDION
// =============================================

function initFAQAccordion() {
  const faqItems = document.querySelectorAll('.faq-item');
  
  faqItems.forEach(item => {
    const question = item.querySelector('.faq-question');
    
    question?.addEventListener('click', () => {
      const isActive = item.classList.contains('active');
      
      // Close all other items
      faqItems.forEach(otherItem => {
        if (otherItem !== item) {
          otherItem.classList.remove('active');
        }
      });
      
      // Toggle current item
      item.classList.toggle('active');
    });
  });
}

// =============================================
// MULTI-STEP QUOTE FORM
// =============================================

// ---- REV WEB staging intake: one enquiry -> one CRM lead (server decides workspace and recipient).
let revWebIntakeKey = null;
// Ad and QR links carry utm_* tags: remember them for this visit so the lead shows which ad it came from.
function revWebTracking() {
  try {
    const q = new URLSearchParams(globalThis.location?.search || '');
    const tags = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].filter(k => q.get(k)).map(k => k.slice(4) + '=' + q.get(k).slice(0, 60)).join(', ');
    if (tags) globalThis.sessionStorage?.setItem('rev_web_tracking', tags);
    return tags || globalThis.sessionStorage?.getItem('rev_web_tracking') || null;
  } catch { return null; }
}
revWebTracking();
const REV_WEB_PACKAGES = { starter: 'starter', business: 'business', growth: 'growth', custom: 'enterprise' };
function revWebEnquiryFromPayload(p) {
  const clean = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const list = v => (Array.isArray(v) && v.length ? v.join(', ') : null);
  const summary = [
    ['Project', p.project_type], ['Business type', p.business_type], ['Current site', p.current_url],
    ['Audience', p.target_audience], ['Pages', p.page_count], ['Budget', p.budget],
    ['Pages needed', list(p.pages_needed)], ['Features', list(p.features_needed)],
    ['Design add-ons', list(p.design_addons)], ['Care plan', p.maintenance_plan],
    ['Payment', p.payment_option], ['Launch', p.launch_date], ['Preferred contact', p.contact_method],
    ['Came from', revWebTracking()],
  ].filter(([, v]) => v).map(([k, v]) => k + ': ' + v).join('\n');
  const message = [clean(p.project_details, 1200), summary].filter(Boolean).join('\n\n').slice(0, 2000);
  const phone = clean(p.phone, 40);
  const enquiry = {
    name: clean(p.full_name, 120), email: clean(p.email, 254), business: clean(p.business_name, 160),
    phone: phone && /^[0-9 +()-]+$/.test(phone) ? phone : null,
    sector: 'other', message: message || null, package: REV_WEB_PACKAGES[p.selected_package] || null,
  };
  for (const k of Object.keys(enquiry)) if (enquiry[k] === null) delete enquiry[k];
  return enquiry;
}
async function submitRevWebEnquiry(config, payload) {
  if (!/^https?:\/\//.test(config.url || '') || !config.key) throw new Error('Intake unavailable');
  // One key per enquiry: retries and double taps reuse it, so the server never makes a second lead.
  revWebIntakeKey = revWebIntakeKey || (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : null);
  if (!revWebIntakeKey) throw new Error('Intake unavailable');
  const response = await fetch(config.url.replace(/\/$/, '') + '/rest/v1/rpc/submit_rev_web_enquiry', {
    method: 'POST',
    headers: { apikey: config.key, Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_idempotency_key: revWebIntakeKey, p_enquiry: revWebEnquiryFromPayload(payload) }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || !body.reference) throw new Error('Intake failed');
  return body;
}

function initQuoteForm() {
  const form = document.getElementById('quote-form');
  if (!form) return;

  const steps = form.querySelectorAll('.form-step');
  const progressSteps = document.querySelectorAll('.progress-step');
  const prevBtn = document.getElementById('prev-btn');
  const nextBtn = document.getElementById('next-btn');
  const submitBtn = document.getElementById('submit-btn');
  const formSuccess = document.querySelector('.form-success');
  
  let currentStep = 0;

  // Initialize
  updateForm();

  // Next button
  nextBtn?.addEventListener('click', () => {
    if (validateStep(currentStep)) {
      currentStep++;
      updateForm();
    }
  });

  // Previous button
  prevBtn?.addEventListener('click', () => {
    currentStep--;
    updateForm();
  });

  // Form submission
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitBtn.disabled) return;
    if (currentStep < steps.length - 1) {
      nextBtn.click();
      return;
    }
    for (let i=0; i<steps.length; i++) {
      if (!validateStep(i)) {
        currentStep=i;
        updateForm();
        steps[i].querySelector('.error')?.focus();
        return;
      }
    }

    submitBtn.classList.add('loading');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';

    // Collect form data
    const formData = new FormData(form);
    
    // Build explicit payload object
    const payload = {
      full_name: formData.get("full_name"),
      business_name: formData.get("business_name") || null,
      email: formData.get("email"),
      phone: formData.get("phone") || null,
      contact_method: formData.get("contact_method") || "email",

      project_type: formData.get("project_type") || null,
      current_url: formData.get("current_url") || null,
      business_type: formData.get("business_type") || null,
      target_audience: formData.get("target_audience") || null,
      page_count: formData.get("page_count") || null,
      budget: formData.get("budget") || null,

      selected_package: formData.get("selected_package") || null,
      payment_option: formData.get("payment_option") || null,
      maintenance_plan: formData.get("maintenance_plan") || null,
      design_addons: formData.getAll("design_addons"),

      pages_needed: formData.getAll("pages_needed"),
      features_needed: formData.getAll("features_needed"),
      branding_ready: formData.get("branding_ready") || null,
      content_ready: formData.get("content_ready") || null,
      assets_ready: formData.get("assets_ready") || null,

      launch_date: formData.get("launch_date") || null,
      start_soon: formData.get("start_soon") || null,
      deposit_ok: formData.get("deposit_ok") || null,
      project_details: formData.get("project_details") || null
    };

    // Supabase integration
    const saveQuote = async () => {
      if (!(window.SUPABASE_URL && window.SUPABASE_ANON_KEY && window.supabase)) throw new Error('Quote storage unavailable');
      const supabase = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
      const { error } = await supabase.from('quotes').insert([payload]);
      if (error) throw error;
    };
    try {
      if (window.REV_WEB_INTAKE) {
        // REV CRM intake (one enquiry -> one lead). Live only when the production build switches it on.
        try {
          const result = await submitRevWebEnquiry(window.REV_WEB_INTAKE, payload);
          revWebIntakeKey = null;
          const reference = document.getElementById('rev-web-reference');
          if (reference) reference.textContent = 'Reference: ' + shortReference(result.reference);
        } catch (intakeError) {
          // Backup: if REV is unavailable, keep the enquiry in the quotes table (staging has no quotes config).
          if (!window.SUPABASE_URL) throw intakeError;
          await saveQuote();
          revWebIntakeKey = null;
        }
      } else {
        await saveQuote();
      }
      // Show success state
      form.style.display = 'none';
      document.querySelector('.form-progress').style.display = 'none';
      formSuccess.classList.add('active');
      formSuccess.focus();
    } catch (error) {

      alert('There was an error submitting your request. Please try again or email info@revivementors.com.');
    } finally {
      submitBtn.classList.remove('loading');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit Request';
    }
  });

  function updateForm() {
    // Update step visibility
    steps.forEach((step, index) => {
      step.classList.toggle('active', index === currentStep);
    });
    
    // Update progress indicators
    progressSteps.forEach((step, index) => {
      step.classList.remove('active', 'completed');
      if (index === currentStep) {
        step.classList.add('active');
      } else if (index < currentStep) {
        step.classList.add('completed');
      }
    });
    
    // Update buttons
    if (prevBtn) prevBtn.style.display = currentStep === 0 ? 'none' : 'inline-flex';
    if (nextBtn) nextBtn.style.display = currentStep === steps.length - 1 ? 'none' : 'inline-flex';
    if (submitBtn) submitBtn.style.display = currentStep === steps.length - 1 ? 'inline-flex' : 'none';
    
    // Scroll form into view
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function validateStep(stepIndex) {
    const currentStepEl = steps[stepIndex];
    let isValid = true;
    
    // Clear previous errors
    currentStepEl.querySelectorAll('.form-error').forEach(el => el.remove());
    currentStepEl.querySelectorAll('.error').forEach(el => el.classList.remove('error'));
    
    // Validate required fields
    const requiredFields = currentStepEl.querySelectorAll('[required],input[type=url],input[type=tel]');
    
    requiredFields.forEach(field => {
      if (field.required && !field.value.trim()) {
        isValid = false;
        showError(field, 'This field is required');
      } else if (field.type === 'email' && !isValidEmail(field.value)) {
        isValid = false;
        showError(field, 'Please enter a valid email address');
      } else if (field.type === 'tel' && field.value && !isValidPhone(field.value)) {
        isValid = false;
        showError(field, 'Please enter a valid phone number');
      } else if (field.type === 'url' && field.value && !isValidUrl(field.value)) {
        isValid = false;
        showError(field, 'Please enter a valid URL');
      }
    });
    
    return isValid;
  }

  function showError(field, message) {
    field.classList.add('error');
    const error = document.createElement('div');
    error.className = 'form-error';
    error.textContent = message;
    field.parentNode.appendChild(error);
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function isValidPhone(phone) {
    return /^[\d\s\-+()]{7,20}$/.test(phone);
  }

  function isValidUrl(url) {
    try {
      new URL(url);
      return true;
    } catch {
      return /^[\w\-.]+(\.[\w\-]+)+/.test(url);
    }
  }
}

// =============================================
// UTILITY FUNCTIONS
// =============================================

/**
 * Debounce function for performance optimization
 */
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

/**
 * Throttle function for scroll handlers
 */
function throttle(func, limit) {
  let inThrottle;
  return function(...args) {
    if (!inThrottle) {
      func.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
}

// =============================================
// ADDITIONAL INTERACTIONS
// =============================================

// Add hover effect to portfolio cards on touch devices
document.addEventListener('touchstart', function() {}, { passive: true });

// Handle form input animations
document.querySelectorAll('.form-input, .form-textarea').forEach(input => {
  input.addEventListener('focus', function() {
    this.parentElement?.classList.add('focused');
  });
  
  input.addEventListener('blur', function() {
    this.parentElement?.classList.remove('focused');
    if (this.value) {
      this.parentElement?.classList.add('has-value');
    } else {
      this.parentElement?.classList.remove('has-value');
    }
  });
});

// Keyboard navigation improvements
document.addEventListener('keydown', (e) => {
  // Add focus styles for keyboard navigation
  if (e.key === 'Tab') {
    document.body.classList.add('keyboard-nav');
  }
});

document.addEventListener('mousedown', () => {
  document.body.classList.remove('keyboard-nav');
});

// =============================================
// PERFORMANCE: Lazy load images when needed
// =============================================

if ('IntersectionObserver' in window) {
  const lazyImages = document.querySelectorAll('img[data-src]');
  
  const imageObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const img = entry.target;
        img.src = img.dataset.src;
        img.removeAttribute('data-src');
        imageObserver.unobserve(img);
      }
    });
  });
  
  lazyImages.forEach(img => imageObserver.observe(img));
}

// =============================================
// EXPORT FOR MODULE USE (if needed)
// =============================================

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    initNavigation,
    initScrollReveal,
    initFAQAccordion,
    initQuoteForm,
    initSmoothScroll,
    initVideoPlayer
  };
}

// =============================================
// VIDEO PLAYER CONTROLS
// =============================================

function initVideoPlayer() {
  const video = document.getElementById('showcase-video');
  const playPauseBtn = document.getElementById('playPauseBtn');
  const bigPlayBtn = document.getElementById('bigPlayBtn');
  const videoOverlay = document.getElementById('videoOverlay');
  const muteBtn = document.getElementById('muteBtn');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const progressBar = document.getElementById('progressBar');
  const videoProgress = document.querySelector('.video-progress');
  const videoTime = document.getElementById('videoTime');
  const videoWrapper = document.querySelector('.video-wrapper');

  if (!video) return;

  // Play/Pause functionality
  function togglePlay() {
    if (video.paused) {
      video.play();
    } else {
      video.pause();
    }
  }

  // Update play/pause button icons
  function updatePlayButton() {
    const playIcon = playPauseBtn.querySelector('.play-icon');
    const pauseIcon = playPauseBtn.querySelector('.pause-icon');
    
    if (video.paused) {
      playIcon.classList.remove('hidden');
      pauseIcon.classList.add('hidden');
      videoOverlay.classList.remove('hidden');
      videoWrapper.classList.remove('playing');
    } else {
      playIcon.classList.add('hidden');
      pauseIcon.classList.remove('hidden');
      videoOverlay.classList.add('hidden');
      videoWrapper.classList.add('playing');
    }
  }

  // Format time in M:SS format
  function formatTime(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }

  // Update progress bar and time display
  function updateProgress() {
    const percent = (video.currentTime / video.duration) * 100;
    progressBar.style.width = `${percent}%`;
    videoTime.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
  }

  // Seek video on progress bar click
  function seekVideo(e) {
    const rect = videoProgress.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;
    video.currentTime = percent * video.duration;
  }

  // Toggle mute
  function toggleMute() {
    video.muted = !video.muted;
    const volumeIcon = muteBtn.querySelector('.volume-icon');
    const mutedIcon = muteBtn.querySelector('.muted-icon');
    
    if (video.muted) {
      volumeIcon.classList.add('hidden');
      mutedIcon.classList.remove('hidden');
    } else {
      volumeIcon.classList.remove('hidden');
      mutedIcon.classList.add('hidden');
    }
  }

  // Toggle fullscreen
  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      if (videoWrapper.requestFullscreen) {
        videoWrapper.requestFullscreen();
      } else if (videoWrapper.webkitRequestFullscreen) {
        videoWrapper.webkitRequestFullscreen();
      } else if (videoWrapper.mozRequestFullScreen) {
        videoWrapper.mozRequestFullScreen();
      } else if (videoWrapper.msRequestFullscreen) {
        videoWrapper.msRequestFullscreen();
      }
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      } else if (document.mozCancelFullScreen) {
        document.mozCancelFullScreen();
      } else if (document.msExitFullscreen) {
        document.msExitFullscreen();
      }
    }
  }

  // Event listeners
  playPauseBtn?.addEventListener('click', togglePlay);
  bigPlayBtn?.addEventListener('click', togglePlay);
  videoOverlay?.addEventListener('click', togglePlay);
  muteBtn?.addEventListener('click', toggleMute);
  fullscreenBtn?.addEventListener('click', toggleFullscreen);
  videoProgress?.addEventListener('click', seekVideo);
  
  video.addEventListener('play', updatePlayButton);
  video.addEventListener('pause', updatePlayButton);
  video.addEventListener('timeupdate', updateProgress);
  video.addEventListener('loadedmetadata', () => {
    videoTime.textContent = `0:00 / ${formatTime(video.duration)}`;
  });
  
  // Reset on video end
  video.addEventListener('ended', () => {
    video.currentTime = 0;
    updatePlayButton();
  });

  // Keyboard controls
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    
    const videoSection = document.querySelector('.video-showcase');
    const rect = videoSection?.getBoundingClientRect();
    const isVisible = rect && rect.top < window.innerHeight && rect.bottom > 0;
    
    if (isVisible) {
      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'm':
          toggleMute();
          break;
        case 'f':
          toggleFullscreen();
          break;
        case 'arrowleft':
          video.currentTime = Math.max(0, video.currentTime - 5);
          break;
        case 'arrowright':
          video.currentTime = Math.min(video.duration, video.currentTime + 5);
          break;
      }
    }
  });
}


// Short, customer-friendly reference (e.g. REV-6D944C). The full ID stays in the REV CRM.
function shortReference(id) {
  return 'REV-' + String(id || '').replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase();
}
