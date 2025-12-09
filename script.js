/*
 * Simple Coloring Book implementation in plain JavaScript.
 *
 * This script allows the user to upload a line drawing image, select a color from a palette,
 * and fill connected regions in the image. It includes basic undo/redo functionality.
 */

// Global variables for canvas, context, current image, selected color and history stacks
const canvas = document.getElementById('drawing-canvas');
const ctx = canvas.getContext('2d');
let currentImage = null;
let originalImageData = null; // Store original line art
let selectedColor = [0, 0, 0, 255]; // Default color: black
const undoStack = [];
const redoStack = [];
let borderEnabled = true; // Default: border enabled
let zoomLevel = 1.0; // Current zoom level (1.0 = 100%)
const MIN_ZOOM = 0.5; // Minimum zoom level (50%)
const MAX_ZOOM = 3.0; // Maximum zoom level (300%)
const ZOOM_STEP = 0.25; // Zoom increment/decrement step

// Tolerance used during flood fill to decide whether a pixel matches the target region.
// A higher tolerance will blend more anti‑aliased edge pixels into the fill region. We
// switched to using a Euclidean distance in colour space (see `colorsMatch` below),
// therefore this value reflects the maximum total colour difference (0–441). A value
// around 80–120 works well for common scanned/anti‑aliased line art. Feel free to
// experiment to suit your source images.
const FILL_TOLERANCE = 100;

/**
 * Converts a hex color string to an RGBA array. Accepts formats like '#RRGGBB' or '#RGB'.
 * @param {string} hex - The hex color string.
 * @returns {number[]} An array [r, g, b, a].
 */
function hexToRgba(hex) {
  let r, g, b;
  hex = hex.replace('#', '');
  if (hex.length === 3) {
    r = parseInt(hex[0] + hex[0], 16);
    g = parseInt(hex[1] + hex[1], 16);
    b = parseInt(hex[2] + hex[2], 16);
  } else if (hex.length === 6) {
    r = parseInt(hex.substring(0, 2), 16);
    g = parseInt(hex.substring(2, 4), 16);
    b = parseInt(hex.substring(4, 6), 16);
  } else {
    throw new Error('Invalid hex color');
  }
  return [r, g, b, 255];
}

/**
 * Compare two RGBA colors with an optional tolerance for each channel.
 * @param {number[]} c1 - First color [r, g, b, a].
 * @param {number[]} c2 - Second color [r, g, b, a].
 * @param {number} tolerance - Acceptable difference per channel.
 * @returns {boolean} True if colors match within tolerance.
 */
function colorsMatch(c1, c2, tolerance = 0) {
  // Compute Euclidean distance in RGB space (alpha channel ignored). We avoid
  // per‑channel strict comparisons which previously left stray grey pixels
  // around the edges. Anti‑aliased pixels adjacent to outlines are often
  // slightly darker/lighter, so their total colour difference from the target
  // colour may still fall within the tolerance radius. The returned distance
  // ranges between 0 and ~441 (sqrt(255^2*3)).
  const dr = c1[0] - c2[0];
  const dg = c1[1] - c2[1];
  const db = c1[2] - c2[2];
  const distance = Math.sqrt(dr * dr + dg * dg + db * db);
  return distance <= tolerance;
}

/**
 * Flood fill algorithm using a stack (iterative implementation to avoid recursion). It fills
 * contiguous pixels starting from (x, y) that match the target color.
 *
 * @param {Uint8ClampedArray} data - Image data array (canvas pixel data).
 * @param {number} width - Image width in pixels.
 * @param {number} height - Image height in pixels.
 * @param {number} x - Starting x coordinate for flood fill.
 * @param {number} y - Starting y coordinate for flood fill.
 * @param {number[]} targetColor - The color to replace [r, g, b, a].
 * @param {number[]} fillColor - The fill color [r, g, b, a].
 * @param {number} tolerance - Optional tolerance for matching colors.
 */
function floodFill(data, width, height, x, y, targetColor, fillColor, tolerance) {
  const pixelStack = [];
  pixelStack.push([x, y]);

  const offset = (x, y) => (y * width + x) * 4;
  // If target equals fill, skip
  if (colorsMatch(targetColor, fillColor)) return;

  while (pixelStack.length > 0) {
    const [px, py] = pixelStack.pop();
    let currentX = px;

    // Move left until color does not match
    let index = offset(currentX, py);
    while (currentX >= 0) {
      const currentColor = [
        data[index],
        data[index + 1],
        data[index + 2],
        data[index + 3],
      ];
      if (!colorsMatch(currentColor, targetColor, tolerance)) break;
      currentX--;
      index -= 4;
    }
    currentX++;

    let reachLeft = false;
    let reachRight = false;

    // Fill rightwards
    for (; currentX < width; currentX++) {
      index = offset(currentX, py);
      const currentColor = [
        data[index],
        data[index + 1],
        data[index + 2],
        data[index + 3],
      ];
      if (!colorsMatch(currentColor, targetColor, tolerance)) break;
      // Set pixel to fillColor
      data[index] = fillColor[0];
      data[index + 1] = fillColor[1];
      data[index + 2] = fillColor[2];
      data[index + 3] = fillColor[3];

      // Add pixel above if matching
      if (py > 0) {
        const upIndex = offset(currentX, py - 1);
        const upColor = [
          data[upIndex],
          data[upIndex + 1],
          data[upIndex + 2],
          data[upIndex + 3],
        ];
        if (colorsMatch(upColor, targetColor, tolerance)) {
          if (!reachLeft) {
            pixelStack.push([currentX, py - 1]);
            reachLeft = true;
          }
        } else if (reachLeft) {
          reachLeft = false;
        }
      }
      // Add pixel below if matching
      if (py < height - 1) {
        const downIndex = offset(currentX, py + 1);
        const downColor = [
          data[downIndex],
          data[downIndex + 1],
          data[downIndex + 2],
          data[downIndex + 3],
        ];
        if (colorsMatch(downColor, targetColor, tolerance)) {
          if (!reachRight) {
            pixelStack.push([currentX, py + 1]);
            reachRight = true;
          }
        } else if (reachRight) {
          reachRight = false;
        }
      }
    }
  }
}

/**
 * Easing function for smooth acceleration and deceleration (ease-in-out).
 * @param {number} t - Progress from 0 to 1.
 * @returns {number} Eased value.
 */
function easeInOutCubic(t) {
  return t < 0.5
    ? 4 * t * t * t
    : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Easing function for smooth start (ease-out).
 * @param {number} t - Progress from 0 to 1.
 * @returns {number} Eased value.
 */
function easeOutQuad(t) {
  return 1 - (1 - t) * (1 - t);
}

/**
 * Physics-based easing: exponential ease-out for natural deceleration.
 * Mimics real-world physics with smooth deceleration.
 * @param {number} t - Progress from 0 to 1.
 * @returns {number} Eased value.
 */
function easeOutExpo(t) {
  return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

/**
 * Physics-based easing: elastic ease-out for smooth, bouncy motion.
 * @param {number} t - Progress from 0 to 1.
 * @returns {number} Eased value.
 */
function easeOutElastic(t) {
  const c4 = (2 * Math.PI) / 3;
  return t === 0
    ? 0
    : t === 1
    ? 1
    : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
}

/**
 * Fast, swift motion with no delays - continuous flow.
 * @param {number} t - Progress from 0 to 1.
 * @returns {number} Eased value.
 */
function swiftFlowMotion(t) {
  // Fast, continuous flow with slight ease-out for smoothness
  // No waiting at start or end - immediate and swift
  return 1 - Math.pow(1 - t, 2.5); // Fast ease-out, no delays
}

/**
 * Animated flood fill with physics-based smooth animation.
 * Features distance-based wave spreading, easing, and gradual color fade-in.
 *
 * @param {ImageData} imageData - The image data to fill.
 * @param {number} width - Image width in pixels.
 * @param {number} height - Image height in pixels.
 * @param {number} x - Starting x coordinate for flood fill.
 * @param {number} y - Starting y coordinate for flood fill.
 * @param {number[]} targetColor - The color to replace [r, g, b, a].
 * @param {number[]} fillColor - The fill color [r, g, b, a].
 * @param {number} tolerance - Optional tolerance for matching colors.
 * @param {Function} onComplete - Callback when animation completes.
 */
function animatedFloodFill(imageData, width, height, x, y, targetColor, fillColor, tolerance, onComplete) {
  const data = imageData.data;
  const pixelStack = [];
  const pixelsToFill = [];
  pixelStack.push([x, y]);

  const offset = (x, y) => (y * width + x) * 4;
  // If target equals fill, skip
  if (colorsMatch(targetColor, fillColor)) {
    if (onComplete) onComplete();
    return;
  }

  // First pass: collect all pixels that need to be filled
  const visited = new Set();
  while (pixelStack.length > 0) {
    const [px, py] = pixelStack.pop();
    let currentX = px;

    // Move left until color does not match
    let index = offset(currentX, py);
    while (currentX >= 0) {
      const currentColor = [
        data[index],
        data[index + 1],
        data[index + 2],
        data[index + 3],
      ];
      if (!colorsMatch(currentColor, targetColor, tolerance)) break;
      currentX--;
      index -= 4;
    }
    currentX++;

    let reachLeft = false;
    let reachRight = false;

    // Fill rightwards
    for (; currentX < width; currentX++) {
      index = offset(currentX, py);
      const pixelKey = `${currentX},${py}`;
      
      // Skip if already visited
      if (visited.has(pixelKey)) continue;
      
      const currentColor = [
        data[index],
        data[index + 1],
        data[index + 2],
        data[index + 3],
      ];
      if (!colorsMatch(currentColor, targetColor, tolerance)) break;
      
      // Mark as visited and add to fill list with distance from start point
      visited.add(pixelKey);
      const distance = Math.sqrt((currentX - x) * (currentX - x) + (py - y) * (py - y));
      pixelsToFill.push({ x: currentX, y: py, distance: distance });

      // Add pixel above if matching
      if (py > 0) {
        const upIndex = offset(currentX, py - 1);
        const upColor = [
          data[upIndex],
          data[upIndex + 1],
          data[upIndex + 2],
          data[upIndex + 3],
        ];
        if (colorsMatch(upColor, targetColor, tolerance)) {
          if (!reachLeft) {
            pixelStack.push([currentX, py - 1]);
            reachLeft = true;
          }
        } else if (reachLeft) {
          reachLeft = false;
        }
      }
      // Add pixel below if matching
      if (py < height - 1) {
        const downIndex = offset(currentX, py + 1);
        const downColor = [
          data[downIndex],
          data[downIndex + 1],
          data[downIndex + 2],
          data[downIndex + 3],
        ];
        if (colorsMatch(downColor, targetColor, tolerance)) {
          if (!reachRight) {
            pixelStack.push([currentX, py + 1]);
            reachRight = true;
          }
        } else if (reachRight) {
          reachRight = false;
        }
      }
    }
  }

  // Sort pixels by distance from start point for wave-like spreading effect
  pixelsToFill.sort((a, b) => a.distance - b.distance);
  
  // Animation parameters - very fast and swift, no delays
  const startTime = performance.now();
  const duration = 150 + (pixelsToFill.length * 0.08); // Very fast: 150ms base + 0.08ms per pixel
  let currentIndex = 0;

  function animate() {
    const currentTime = performance.now();
    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);
    
    // Use swift flow motion - no waiting at start or end
    const easedProgress = swiftFlowMotion(progress);
    const targetIndex = Math.floor(easedProgress * pixelsToFill.length);
    
    // Fill pixels progressively with exact fill color (100% accuracy)
    while (currentIndex < targetIndex && currentIndex < pixelsToFill.length) {
      const pixel = pixelsToFill[currentIndex];
      const index = offset(pixel.x, pixel.y);
      
      // Apply exact fill color immediately - no interpolation, no opacity changes
      // This ensures 100% accuracy matching the non-animated version
      data[index] = fillColor[0];
      data[index + 1] = fillColor[1];
      data[index + 2] = fillColor[2];
      data[index + 3] = fillColor[3];
      
      currentIndex++;
    }
    
    // Update canvas
    ctx.putImageData(imageData, 0, 0);
    
    if (progress < 1) {
      requestAnimationFrame(animate);
    } else {
      // Final pass: ensure ALL pixels have exact fill color (guaranteed accuracy)
      for (let i = currentIndex; i < pixelsToFill.length; i++) {
        const pixel = pixelsToFill[i];
        const index = offset(pixel.x, pixel.y);
        data[index] = fillColor[0];
        data[index + 1] = fillColor[1];
        data[index + 2] = fillColor[2];
        data[index + 3] = fillColor[3];
      }
      ctx.putImageData(imageData, 0, 0);
      if (onComplete) onComplete();
    }
  }

  // Start animation
  requestAnimationFrame(animate);
}

/**
 * Save the current canvas state to the undo stack.
 * Clears the redo stack when new actions occur.
 */
function saveState() {
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  undoStack.push(imageData);
  // Limit history to avoid memory issues
  if (undoStack.length > 20) {
    undoStack.shift();
  }
  // Clear redo when new action is taken
  redoStack.length = 0;
  document.getElementById('undo-btn').disabled = false;
  document.getElementById('redo-btn').disabled = true;
}

/**
 * Restore the canvas to a saved ImageData state.
 * @param {ImageData} imageData - The image data to restore.
 */
function restoreState(imageData) {
  ctx.putImageData(imageData, 0, 0);
}

/**
 * Initialize the color palette with a set of predefined colors.
 * You can customize this palette as needed.
 */
function initPalette() {
  const paletteEl = document.getElementById('palette');
  // Define palette entries with optional gradient backgrounds. The 'color'
  // field specifies the actual fill color; 'gradient' can be used to style
  // the swatch for a richer palette appearance. Feel free to add more.
  // A richer palette featuring a wide selection of solids and gradient swatches. Each
  // entry contains a `color` used for filling and an optional `gradient` used for the
  // swatch’s appearance. You can add or modify entries to suit your taste.
  const paletteEntries = [
    // Pinks & Purples
    { color: '#FF007F' }, { color: '#FF1493' }, { color: '#C71585' }, { color: '#800080' }, { color: '#4B0082' },
    { color: '#8A2BE2' }, { color: '#DA70D6' }, { color: '#BA55D3' },
    // Blues & Teals
    { color: '#0000FF' }, { color: '#4169E1' }, { color: '#00BFFF' }, { color: '#1E90FF' }, { color: '#40E0D0' }, { color: '#20B2AA' }, { color: '#008080' },
    // Greens
    { color: '#008000' }, { color: '#228B22' }, { color: '#2E8B57' }, { color: '#3CB371' }, { color: '#32CD32' }, { color: '#006400' },
    // Yellows & Oranges
    { color: '#FFD700' }, { color: '#FFA500' }, { color: '#FF8C00' }, { color: '#FF4500' }, { color: '#DC143C' }, { color: '#E9967A' },
    // Browns & Neutrals
    { color: '#A52A2A' }, { color: '#8B4513' }, { color: '#D2691E' }, { color: '#CD853F' }, { color: '#B8860B' },
    // Greys & Blacks
    { color: '#696969' }, { color: '#808080' }, { color: '#A9A9A9' }, { color: '#D3D3D3' }, { color: '#000000' },
    // Gradient style swatches – the fill colour is the first colour in the gradient
    { color: '#34e89e', gradient: 'linear-gradient(to right, #34e89e, #0f3443)' },
    { color: '#ff9a9e', gradient: 'linear-gradient(to right, #ff9a9e, #fecfef)' },
    { color: '#f6d365', gradient: 'linear-gradient(to right, #f6d365, #fda085)' },
    { color: '#FF7E5F', gradient: 'linear-gradient(to right, #FF7E5F, #FEB47B)' },
    { color: '#6A11CB', gradient: 'linear-gradient(to right, #6A11CB, #2575FC)' },
    { color: '#00F260', gradient: 'linear-gradient(to right, #00F260, #0575E6)' },
    { color: '#f7971e', gradient: 'linear-gradient(to right, #f7971e, #ffd200)' },
    { color: '#c471f5', gradient: 'linear-gradient(to right, #c471f5, #fa71cd)' },
    { color: '#12c2e9', gradient: 'linear-gradient(to right, #12c2e9, #f64f59)' },
    { color: '#FAD961', gradient: 'linear-gradient(to right, #FAD961, #F76B1C)' },
    { color: '#43cea2', gradient: 'linear-gradient(to right, #43cea2, #185a9d)' }
  ];
  paletteEntries.forEach((entry) => {
    const swatch = document.createElement('div');
    swatch.classList.add('color-swatch');
    // Apply gradient or solid background
    if (entry.gradient) {
      swatch.style.backgroundImage = entry.gradient;
    } else {
      swatch.style.backgroundColor = entry.color;
    }
    swatch.dataset.color = entry.color;
    paletteEl.appendChild(swatch);
  });
  // Delegate click events to palette container to handle selection robustly
  paletteEl.addEventListener('click', (e) => {
    const target = e.target;
    if (target.classList.contains('color-swatch')) {
      const color = target.dataset.color;
      selectColor(color, target);
    }
  });
  // Select the first color by default if any
  if (paletteEl.firstChild) {
    selectColor(paletteEl.firstChild.dataset.color, paletteEl.firstChild);
  }
}

/**
 * Select a color from the palette. Updates the selectedColor variable and UI state.
 * @param {string} hex - The hex value of the color to select.
 * @param {HTMLElement} swatchEl - The DOM element of the swatch clicked.
 */
function selectColor(hex, swatchEl) {
  // Update selectedColor
  selectedColor = hexToRgba(hex);
  // Remove selected class from other swatches
  const paletteEl = document.getElementById('palette');
  paletteEl.querySelectorAll('.color-swatch').forEach((el) => {
    el.classList.remove('selected');
  });
  // Add selected class to clicked swatch
  swatchEl.classList.add('selected');
}

/**
 * Handle the click event on the canvas. It will perform a flood fill based on
 * the clicked pixel's color.
 * @param {MouseEvent} event - The click event.
 */
function handleCanvasClick(event) {
  if (!currentImage) return; // nothing to fill
  
  const rect = canvas.getBoundingClientRect();
  // Get coordinates relative to canvas, accounting for zoom
  // When zoomed, the visual size changes but canvas dimensions stay the same
  const x = Math.floor((event.clientX - rect.left) * (canvas.width / rect.width));
  const y = Math.floor((event.clientY - rect.top) * (canvas.height / rect.height));
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  const index = (y * canvas.width + x) * 4;
  const targetColor = [
    data[index],
    data[index + 1],
    data[index + 2],
    data[index + 3],
  ];
  
  // If borders are ON, lock border lines (don't allow painting on them)
  if (borderEnabled) {
    // Check if the clicked pixel is a dark border line
    if (isDarkLine(targetColor)) {
      // User clicked on a border line, don't allow painting (border is locked)
      return;
    }
  }
  // If borders are OFF, allow painting anywhere (no restrictions)
  
  // If the target color is the same as fill color, do nothing
  if (colorsMatch(targetColor, selectedColor)) return;
  // Save current state to undo stack before fill
  saveState();
  // Perform animated flood fill with smooth paint flow
  animatedFloodFill(imageData, canvas.width, canvas.height, x, y, targetColor, selectedColor, FILL_TOLERANCE);
}

/**
 * Handle image upload. Reads the file, loads it into an Image object, and draws it on the canvas.
 */
function handleImageUpload() {
  const fileInput = document.getElementById('image-upload');
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      const img = new Image();
      img.onload = () => {
        // Adjust canvas size to image aspect ratio
        const maxDimension = 600;
        let drawWidth = img.width;
        let drawHeight = img.height;
        if (img.width > img.height) {
          // landscape
          if (img.width > maxDimension) {
            const scale = maxDimension / img.width;
            drawWidth = maxDimension;
            drawHeight = img.height * scale;
          }
        } else {
          // portrait or square
          if (img.height > maxDimension) {
            const scale = maxDimension / img.height;
            drawHeight = maxDimension;
            drawWidth = img.width * scale;
          }
        }
        // Clear canvas
        canvas.width = drawWidth;
        canvas.height = drawHeight;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        // Draw image
        ctx.drawImage(img, 0, 0, drawWidth, drawHeight);
        currentImage = img;
        // Store original image data for border line restoration
        originalImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        // Clear history stacks when new image loaded
        undoStack.length = 0;
        redoStack.length = 0;
        document.getElementById('undo-btn').disabled = true;
        document.getElementById('redo-btn').disabled = true;
      };
      img.src = evt.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Undo the last fill action.
 */
function undo() {
  if (undoStack.length === 0) return;
  const lastState = undoStack.pop();
  // Push current state to redo stack
  const currentState = ctx.getImageData(0, 0, canvas.width, canvas.height);
  redoStack.push(currentState);
  restoreState(lastState);
  // Update button states
  document.getElementById('redo-btn').disabled = false;
  if (undoStack.length === 0) {
    document.getElementById('undo-btn').disabled = true;
  }
}

/**
 * Redo the last undone action.
 */
function redo() {
  if (redoStack.length === 0) return;
  const redoState = redoStack.pop();
  // Save current state to undo stack
  const currentState = ctx.getImageData(0, 0, canvas.width, canvas.height);
  undoStack.push(currentState);
  restoreState(redoState);
  // Update button states
  document.getElementById('undo-btn').disabled = false;
  if (redoStack.length === 0) {
    document.getElementById('redo-btn').disabled = true;
  }
}

/**
 * Check if a pixel is a black/dark line (border line).
 * @param {number[]} color - RGBA color array.
 * @returns {boolean} True if the color represents a dark line.
 */
function isDarkLine(color) {
  const [r, g, b] = color;
  // Consider pixels dark if they are very dark (low brightness)
  // and close to black/gray (not colorful)
  const brightness = (r + g + b) / 3;
  const isDark = brightness < 100; // Threshold for dark pixels
  // Check if it's close to grayscale (similar R, G, B values)
  const maxDiff = Math.max(Math.abs(r - g), Math.abs(r - b), Math.abs(g - b));
  const isGrayscale = maxDiff < 30;
  return isDark && isGrayscale;
}

/**
 * Remove dark border lines from the canvas while preserving colored fills.
 */
function removeBorderLines() {
  if (!currentImage) return;
  
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  
  // Process each pixel
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    const color = [r, g, b, a];
    
    // If this is a dark line pixel, make it transparent or white
    if (isDarkLine(color)) {
      // Check if this pixel might be part of a colored fill
      // by checking nearby pixels for color
      const x = (i / 4) % canvas.width;
      const y = Math.floor((i / 4) / canvas.width);
      let hasColorNearby = false;
      
      // Check surrounding pixels for colors
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < canvas.width && ny >= 0 && ny < canvas.height) {
            const nIndex = (ny * canvas.width + nx) * 4;
            const nr = data[nIndex];
            const ng = data[nIndex + 1];
            const nb = data[nIndex + 2];
            const nBrightness = (nr + ng + nb) / 3;
            const nMaxDiff = Math.max(Math.abs(nr - ng), Math.abs(nr - nb), Math.abs(ng - nb));
            // If nearby pixel is colorful or bright, keep the line
            if (nBrightness > 100 || nMaxDiff > 30) {
              hasColorNearby = true;
              break;
            }
          }
        }
        if (hasColorNearby) break;
      }
      
      // If no color nearby, remove the dark line
      if (!hasColorNearby) {
        // Make it white/transparent
        data[i] = 255;     // R
        data[i + 1] = 255; // G
        data[i + 2] = 255; // B
        // Keep alpha as is to preserve transparency
      }
    }
  }
  
  ctx.putImageData(imageData, 0, 0);
}

/**
 * Restore border lines by redrawing the original image.
 */
function restoreBorderLines() {
  if (!currentImage || !originalImageData) return;
  
  // Get current canvas state
  const currentImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const currentData = currentImageData.data;
  const originalData = new Uint8ClampedArray(originalImageData.data);
  
  // Overlay original dark lines onto current canvas
  for (let i = 0; i < currentData.length; i += 4) {
    const origR = originalData[i];
    const origG = originalData[i + 1];
    const origB = originalData[i + 2];
    const origColor = [origR, origG, origB, originalData[i + 3]];
    
    // If original had a dark line here, restore it
    if (isDarkLine(origColor)) {
      const currR = currentData[i];
      const currG = currentData[i + 1];
      const currB = currentData[i + 2];
      const currBrightness = (currR + currG + currB) / 3;
      const currMaxDiff = Math.max(Math.abs(currR - currG), Math.abs(currR - currB), Math.abs(currG - currB));
      
      // Restore line if:
      // 1. Current pixel is white/light background (brightness > 150), OR
      // 2. Current pixel is also dark (was part of a line that got colored)
      if (currBrightness > 150 || (currBrightness < 100 && currMaxDiff < 30)) {
        currentData[i] = origR;
        currentData[i + 1] = origG;
        currentData[i + 2] = origB;
        currentData[i + 3] = originalData[i + 3];
      }
    }
  }
  
  ctx.putImageData(currentImageData, 0, 0);
}

/**
 * Toggle the black border lines lock state.
 */
function toggleBorder() {
  borderEnabled = !borderEnabled;
  updateBorderState();
}

/**
 * Update the border state UI based on borderEnabled variable.
 */
function updateBorderState() {
  const toggleBtn = document.getElementById('border-toggle-btn');
  
  if (borderEnabled) {
    toggleBtn.textContent = 'Border Lines: ON';
    toggleBtn.classList.add('active');
    canvas.style.cursor = 'crosshair';
    canvas.title = 'Borders are locked - paint on areas only';
  } else {
    toggleBtn.textContent = 'Border Lines: OFF';
    toggleBtn.classList.remove('active');
    canvas.style.cursor = 'crosshair';
    canvas.title = '';
  }
}

/**
 * Apply zoom transformation to the canvas.
 */
function applyZoom() {
  const canvasContainer = document.querySelector('.canvas-container');
  canvas.style.transform = `scale(${zoomLevel})`;
  canvas.style.transformOrigin = 'center center';
  
  // Update button states
  const zoomInBtn = document.getElementById('zoom-in-btn');
  const zoomOutBtn = document.getElementById('zoom-out-btn');
  
  zoomInBtn.disabled = zoomLevel >= MAX_ZOOM;
  zoomOutBtn.disabled = zoomLevel <= MIN_ZOOM;
}

/**
 * Zoom in on the canvas.
 */
function zoomIn() {
  if (zoomLevel < MAX_ZOOM) {
    zoomLevel = Math.min(zoomLevel + ZOOM_STEP, MAX_ZOOM);
    applyZoom();
  }
}

/**
 * Zoom out on the canvas.
 */
function zoomOut() {
  if (zoomLevel > MIN_ZOOM) {
    zoomLevel = Math.max(zoomLevel - ZOOM_STEP, MIN_ZOOM);
    applyZoom();
  }
}

/**
 * Set up event listeners and initialize the app.
 */
function init() {
  initPalette();
  handleImageUpload();
  canvas.addEventListener('click', handleCanvasClick);
  document.getElementById('undo-btn').addEventListener('click', undo);
  document.getElementById('redo-btn').addEventListener('click', redo);
  document.getElementById('border-toggle-btn').addEventListener('click', toggleBorder);
  document.getElementById('zoom-in-btn').addEventListener('click', zoomIn);
  document.getElementById('zoom-out-btn').addEventListener('click', zoomOut);
  // Initialize border state
  updateBorderState();
  // Initialize zoom
  applyZoom();
}

// Initialize after DOM is loaded
window.addEventListener('DOMContentLoaded', init);