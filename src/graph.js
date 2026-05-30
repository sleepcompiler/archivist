// ─── SEMANTIC FORCE-DIRECTED CANVAS GRAPH ───

export class SemanticGraph {
  constructor(canvasElement, onNodeSelect) {
    this.canvas = canvasElement;
    this.ctx = this.canvas.getContext('2d');
    this.onNodeSelect = onNodeSelect;

    this.nodes = [];
    this.links = [];

    // Simulation settings
    this.gravity = 0.05;      // Pull to center
    this.repulsion = 1200;    // Push nodes apart
    this.springStrength = 0.06; // Spring link strength
    this.damping = 0.85;       // Velocity friction

    // Viewport transforms (Pan/Zoom)
    this.panX = 0;
    this.panY = 0;
    this.zoom = 1;

    // Interaction states
    this.draggedNode = null;
    this.hoveredNode = null;
    this.isPanning = false;
    this.startX = 0;
    this.startY = 0;
    this.animationFrameId = null;

    this.initEvents();
  }

  setData(nodes, links) {
    // Reset nodes but keep coordinates if they already existed
    const coordMap = new Map(this.nodes.map(n => [n.id, { x: n.x, y: n.y }]));

    this.nodes = nodes.map(node => {
      const existing = coordMap.get(node.id);
      return {
        ...node,
        x: existing ? existing.x : (Math.random() - 0.5) * 200 + this.canvas.width / 2,
        y: existing ? existing.y : (Math.random() - 0.5) * 200 + this.canvas.height / 2,
        vx: 0,
        vy: 0,
        radius: 8
      };
    });

    this.links = links.map(link => {
      const sourceNode = this.nodes.find(n => n.id === link.source);
      const targetNode = this.nodes.find(n => n.id === link.target);
      return {
        ...link,
        sourceNode,
        targetNode
      };
    }).filter(l => l.sourceNode && l.targetNode);

    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = rect.width * window.devicePixelRatio;
    this.canvas.height = rect.height * window.devicePixelRatio;
    this.ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
    
    if (this.nodes.length > 0 && this.zoom === 1 && this.panX === 0 && this.panY === 0) {
      this.centerGraph();
    }
  }

  centerGraph() {
    if (this.nodes.length === 0) return;
    
    // Find bounding box
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    this.nodes.forEach(n => {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    });

    const graphWidth = maxX - minX;
    const graphHeight = maxY - minY;
    
    const rect = this.canvas.getBoundingClientRect();
    const midX = minX + graphWidth / 2;
    const midY = minY + graphHeight / 2;

    this.panX = rect.width / 2 - midX;
    this.panY = rect.height / 2 - midY;
  }

  initEvents() {
    window.addEventListener('resize', () => this.resize());

    this.canvas.addEventListener('mousedown', (e) => {
      const { x, y } = this.getCanvasMousePos(e);
      const clicked = this.getNodeAt(x, y);

      if (e.button === 0) { // Left click
        if (clicked) {
          this.draggedNode = clicked;
        } else {
          this.isPanning = true;
          this.startX = e.clientX - this.panX;
          this.startY = e.clientY - this.panY;
        }
      }
    });

    this.canvas.addEventListener('mousemove', (e) => {
      const { x, y } = this.getCanvasMousePos(e);

      if (this.draggedNode) {
        this.draggedNode.x = x;
        this.draggedNode.y = y;
        this.draggedNode.vx = 0;
        this.draggedNode.vy = 0;
      } else if (this.isPanning) {
        this.panX = e.clientX - this.startX;
        this.panY = e.clientY - this.startY;
      } else {
        const hovered = this.getNodeAt(x, y);
        if (hovered !== this.hoveredNode) {
          this.hoveredNode = hovered;
          this.canvas.style.cursor = hovered ? 'pointer' : 'default';
        }
      }
    });

    this.canvas.addEventListener('mouseup', (e) => {
      if (this.draggedNode && e.button === 0) {
        // Trigger select on simple click
        if (this.onNodeSelect) {
          this.onNodeSelect(this.draggedNode);
        }
      }
      this.draggedNode = null;
      this.isPanning = false;
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.draggedNode = null;
      this.isPanning = false;
      this.hoveredNode = null;
    });

    // Zoom event
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      // Translate mouse position before zoom
      const graphMouseX = (mouseX - this.panX) / this.zoom;
      const graphMouseY = (mouseY - this.panY) / this.zoom;

      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
      this.zoom = Math.max(0.2, Math.min(this.zoom * zoomFactor, 4));

      // Translate mouse back to keep focus
      this.panX = mouseX - graphMouseX * this.zoom;
      this.panY = mouseY - graphMouseY * this.zoom;
    });
  }

  getCanvasMousePos(e) {
    const rect = this.canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    
    // Convert screen coordinates to simulation graph space
    return {
      x: (mouseX - this.panX) / this.zoom,
      y: (mouseY - this.panY) / this.zoom
    };
  }

  getNodeAt(x, y) {
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const node = this.nodes[i];
      const dx = node.x - x;
      const dy = node.y - y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < node.radius + 4) { // extra tolerance
        return node;
      }
    }
    return null;
  }

  // ─── PHYSICS ENGINE SIMULATION TICK ───
  tick() {
    const centerX = this.canvas.width / (2 * window.devicePixelRatio);
    const centerY = this.canvas.height / (2 * window.devicePixelRatio);

    // 1. Gravity / Pull to Center
    this.nodes.forEach(n => {
      if (n === this.draggedNode) return;
      const dx = centerX - n.x;
      const dy = centerY - n.y;
      n.vx += dx * this.gravity * 0.05;
      n.vy += dy * this.gravity * 0.05;
    });

    // 2. Node Repulsion (Charge)
    for (let i = 0; i < this.nodes.length; i++) {
      const na = this.nodes[i];
      for (let j = i + 1; j < this.nodes.length; j++) {
        const nb = this.nodes[j];
        const dx = nb.x - na.x;
        const dy = nb.y - na.y;
        const distSq = dx * dx + dy * dy + 1;
        const dist = Math.sqrt(distSq);

        if (dist < 200) { // range of repulsion
          const force = this.repulsion / distSq;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;

          if (na !== this.draggedNode) {
            na.vx -= fx;
            na.vy -= fy;
          }
          if (nb !== this.draggedNode) {
            nb.vx += fx;
            nb.vy += fy;
          }
        }
      }
    }

    // 3. Link Spring Attraction
    this.links.forEach(l => {
      const dx = l.targetNode.x - l.sourceNode.x;
      const dy = l.targetNode.y - l.sourceNode.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      
      const targetDist = l.distance || 80;
      const diff = dist - targetDist;
      const force = diff * this.springStrength;
      
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;

      if (l.sourceNode !== this.draggedNode) {
        l.sourceNode.vx += fx;
        l.sourceNode.vy += fy;
      }
      if (l.targetNode !== this.draggedNode) {
        l.targetNode.vx -= fx;
        l.targetNode.vy -= fy;
      }
    });

    // 4. Update coordinates & apply damping
    this.nodes.forEach(n => {
      if (n === this.draggedNode) return;
      n.x += n.vx;
      n.y += n.vy;
      n.vx *= this.damping;
      n.vy *= this.damping;
    });
  }

  // ─── RENDERING ───
  draw() {
    const rect = this.canvas.getBoundingClientRect();
    this.ctx.clearRect(0, 0, rect.width, rect.height);

    this.ctx.save();
    // Apply pan and zoom
    this.ctx.translate(this.panX, this.panY);
    this.ctx.scale(this.zoom, this.zoom);

    // 1. Draw Links
    this.ctx.lineWidth = 1 / this.zoom;
    this.ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--border-color') || '#cccccc';
    
    this.ctx.beginPath();
    this.links.forEach(l => {
      this.ctx.moveTo(l.sourceNode.x, l.sourceNode.y);
      this.ctx.lineTo(l.targetNode.x, l.targetNode.y);
    });
    this.ctx.stroke();

    // 2. Draw Nodes
    this.nodes.forEach(n => {
      const isHovered = n === this.hoveredNode;
      
      this.ctx.beginPath();
      this.ctx.arc(n.x, n.y, isHovered ? n.radius + 3 : n.radius, 0, Math.PI * 2);
      
      // Node colors based on category
      let fillStyle = '#0078d4'; // default
      if (n.category === 'Coding') fillStyle = '#0078d4';
      else if (n.category === 'Research') fillStyle = '#ff8c00';
      else if (n.category === 'Inbox') fillStyle = '#107c41';
      
      this.ctx.fillStyle = fillStyle;
      this.ctx.fill();

      // Native look node outline
      this.ctx.lineWidth = 1.5 / this.zoom;
      this.ctx.strokeStyle = isHovered ? '#ffffff' : 'rgba(0,0,0,0.15)';
      this.ctx.stroke();

      // Node label
      if (this.zoom > 0.6) {
        this.ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--text-main') || '#1c1c1c';
        this.ctx.font = `${10 / this.zoom}px sans-serif`;
        this.ctx.textAlign = 'center';
        
        // Truncate label text
        let label = n.label || '';
        if (label.length > 20) {
          label = label.substring(0, 18) + '...';
        }
        
        this.ctx.fillText(label, n.x, n.y + n.radius + (12 / this.zoom));
      }
    });

    this.ctx.restore();

    // 3. Draw Hovered Tooltip Overlay
    if (this.hoveredNode) {
      this.drawTooltip(this.hoveredNode);
    }
  }

  drawTooltip(node) {
    const margin = 12;
    const padding = 10;
    const maxTooltipWidth = 240;
    
    this.ctx.save();
    
    // Calculate node screen position
    const screenX = node.x * this.zoom + this.panX;
    const screenY = node.y * this.zoom + this.panY;

    // Set font parameters
    this.ctx.font = '11px sans-serif';
    this.ctx.fillStyle = '#ffffff';

    const text = node.excerpt || node.label || '';
    
    // Wrap text into multiple lines
    const words = text.split(' ');
    const lines = [];
    let currentLine = '';

    for (let i = 0; i < words.length; i++) {
      const testLine = currentLine ? currentLine + ' ' + words[i] : words[i];
      const metrics = this.ctx.measureText(testLine);
      
      if (metrics.width > maxTooltipWidth - padding * 2) {
        lines.push(currentLine);
        currentLine = words[i];
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine) {
      lines.push(currentLine);
    }

    // Measure size
    const lineHeight = 15;
    const tooltipWidth = maxTooltipWidth;
    const tooltipHeight = lines.length * lineHeight + padding * 2;
    
    // Keep within canvas borders
    let tx = screenX + margin;
    let ty = screenY - tooltipHeight / 2;
    
    const rect = this.canvas.getBoundingClientRect();
    if (tx + tooltipWidth > rect.width) {
      tx = screenX - tooltipWidth - margin;
    }
    if (ty + tooltipHeight > rect.height) {
      ty = rect.height - tooltipHeight - margin;
    }
    if (ty < margin) {
      ty = margin;
    }

    // Draw background card (Fluent slate theme style)
    this.ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
    this.ctx.shadowBlur = 8;
    this.ctx.shadowOffsetX = 0;
    this.ctx.shadowOffsetY = 4;
    
    this.ctx.fillStyle = '#202020'; // dark background for tooltip regardless of app theme
    this.ctx.strokeStyle = '#444444';
    this.ctx.lineWidth = 1;
    
    // Round rect function
    this.ctx.beginPath();
    this.ctx.roundRect ? this.ctx.roundRect(tx, ty, tooltipWidth, tooltipHeight, 4) : this.ctx.rect(tx, ty, tooltipWidth, tooltipHeight);
    this.ctx.fill();
    this.ctx.shadowBlur = 0; // reset
    this.ctx.stroke();

    // Draw Text
    this.ctx.fillStyle = '#f0f0f0';
    lines.forEach((line, idx) => {
      this.ctx.fillText(line, tx + padding, ty + padding + (idx * lineHeight) + 10);
    });

    this.ctx.restore();
  }

  start() {
    const loop = () => {
      this.tick();
      this.draw();
      this.animationFrameId = requestAnimationFrame(loop);
    };
    this.animationFrameId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }
  }
}
