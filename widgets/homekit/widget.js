// HomeKit Demo — controls real HomeKit accessories through jsr.fa.home (iOS).
// When the bridge is unavailable (other platforms, permission off, access
// denied) the app says so honestly and shows a clearly-labeled demo device
// panel whose toggles work locally and persist via jsr.storage.
//
// ── Service selector contract (forward-compatible host card) ────────────────
// One HomeKit accessory can expose several services (a two-gang wall switch =
// one accessory + two Switch services, an Apple TV = Television service +
// InputSource services). Every service-level write therefore passes, next to
// the legacy {id, type, value, name, room}:
//
//   serviceIndex — integer index into accessory.services exactly as listed
//   serviceName  — exact HomeKit service name (may be empty)
//   serviceType  — exact HomeKit service type UUID (uppercase)
//
// The current Fa host ignores these extra args (it resolves `type` against the
// FIRST matching characteristic of the accessory), so calls stay harmless
// there; the host card uses them to pick the right service. Without the
// selector only the first service of a multi-service accessory can be written
// — the widget still renders every service so the state is visible.
//
// All HomeKit type strings are real 8-hex-char prefixes + the Apple base
// "-0000-1000-8000-0026BB765291" (the old `0007C-…` constants were missing
// leading zeros and matched nothing, which is why curtains could not work).
(function() {
  var t = jsr.theme;
  var loading = true;
  var bridgeError = null;
  var accessories = null; // real accessories from the bridge
  var homes = null; // real homes from the bridge (home.homes())
  var notice = null;

  // Demo devices — local-only state, never real accessories.
  var DEFAULT_DEVICES = [
    { id: 'living-light', name: 'Ceiling Light', room: 'Living Room',
      type: 'light', on: true },
    { id: 'bedroom-lamp', name: 'Bedside Lamp', room: 'Bedroom',
      type: 'light', on: false },
    { id: 'thermostat', name: 'Thermostat', room: 'Hallway',
      type: 'thermostat', temp: 21.5 },
    { id: 'front-lock', name: 'Front Door', room: 'Entry',
      type: 'lock', locked: true },
    { id: 'curtains', name: 'Curtains', room: 'Bedroom',
      type: 'curtain', position: 0 },
  ];

  var devices = null; // demo panel state (fallback mode only)
  var activity = []; // recent real-mode actions, newest first (cap 8)

  // --- HomeKit type UUIDs ---------------------------------------------------

  var HK_BASE = '-0000-1000-8000-0026BB765291';
  function hk(hex) {
    var s = String(hex).toUpperCase();
    while (s.length < 8) s = '0' + s;
    return s + HK_BASE;
  }

  // Services
  var HK_SVC_LIGHTBULB = hk('43');
  var HK_SVC_OUTLET = hk('47');
  var HK_SVC_SWITCH = hk('49');
  var HK_SVC_THERMOSTAT = hk('4A');
  var HK_SVC_WINDOW = hk('8B');
  var HK_SVC_WINDOW_COVERING = hk('8C');
  var HK_SVC_TELEVISION = hk('D8');
  var HK_SVC_INPUT_SOURCE = hk('D9');
  var HK_SVC_INPUT_SOURCE_ALT = hk('D0');
  // Characteristics
  var HK_POWER = hk('25'); // PowerState / On
  var HK_BRIGHTNESS = hk('08');
  var HK_HUE = hk('13');
  var HK_SATURATION = hk('2F');
  var HK_COLOR_TEMP = hk('CE');
  var HK_CUR_POS = hk('6D'); // CurrentPosition
  var HK_TGT_POS = hk('7C'); // TargetPosition
  var HK_CUR_TEMP = hk('11');
  var HK_TGT_TEMP = hk('35');
  var HK_ACTIVE = hk('B0'); // Television power
  var HK_ACTIVE_ID = hk('E7'); // ActiveIdentifier (selected input)
  var HK_IDENTIFIER = hk('E6'); // InputSource identifier
  var HK_INPUT_TYPE = hk('DB'); // InputSourceType
  var HK_CONFIGURED_NAME = hk('E3');
  var HK_NAME_CHAR = hk('23');

  // Preset colors for lights exposing Hue + Saturation.
  var COLOR_PRESETS = [
    { name: 'Warm', hue: 30, sat: 55 },
    { name: 'Daylight', hue: 55, sat: 22 },
    { name: 'Cool', hue: 210, sat: 22 },
    { name: 'Blue', hue: 228, sat: 92 },
    { name: 'Violet', hue: 275, sat: 85 },
    { name: 'Red', hue: 0, sat: 95 },
  ];
  // Preset color temperatures in mireds (HomeKit uses mireds, not Kelvin).
  var COLOR_TEMPS = [
    { name: 'Warm', mired: 450 },
    { name: 'Neutral', mired: 300 },
    { name: 'Cool', mired: 160 },
  ];

  function log(msg) {
    try { jsr.log('[homekit] ' + msg); } catch (e) {}
  }

  function logActivity(name, action) {
    activity.unshift({ name: name, action: action, at: Date.now() });
    if (activity.length > 8) activity.length = 8;
    try { jsr.storage.set('activity', activity); } catch (e) {}
  }

  function fmtTime(ms) {
    var d = new Date(ms);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function clone(list) {
    return list.map(function(d) {
      var copy = {};
      for (var k in d) copy[k] = d[k];
      return copy;
    });
  }

  function save() {
    jsr.storage.set('devices', devices);
  }

  // Web preview: jsr.fa.home does not exist — show the calm stub instead of
  // dying on a TypeError behind the loading spinner.
  function bridgeAvailable() {
    return typeof jsr !== 'undefined' && jsr.fa && jsr.fa.home;
  }

  function home() { return jsr.fa.home; }

  function renderBridgeStub() {
    jsr.render({
      type: 'center',
      child: {
        type: 'column', mainAxisSize: 'min', crossAxisAlignment: 'center',
        children: [
          { type: 'container', padding: [16, 16, 16, 16],
            color: t.surface, borderRadius: 16, child:
            { type: 'icon', name: 'home', color: '#f59e0b', size: 28 } },
          { type: 'sizedBox', height: 12 },
          { type: 'text', data: 'Runs in the Fa app',
            style: { color: t.text, fontSize: 15,
              fontWeight: 'w600' } },
          { type: 'sizedBox', height: 4 },
          { type: 'text',
            data: 'HomeKit control is not available in the web preview.',
            style: { color: t.muted, fontSize: 12,
              textAlign: 'center' } },
        ],
      },
    });
  }

  function checkBridge() {
    if (!bridgeAvailable()) { loading = false; render(); return; }
    loading = true;
    render();
    home().homes().then(function(result) {
      homes = (result && !result.__error && result.homes) || null;
      render();
    }, function() { /* the list call below reports the bridge error */ });
    log('checkBridge: querying accessories…');
    home().list().then(function(result) {
      loading = false;
      if (result && result.__error) {
        bridgeError = String(result.__error);
        accessories = null;
      } else {
        bridgeError = null;
        accessories = (result && result.accessories) || [];
        log('list ok: ' + accessories.length + ' accessories, categories: ' +
            accessories.map(function(a) {
              return a.name + '=' + a.category; }).join(', '));
        render();
        loading = true; // enrichment phase — keep the spinner honest
        enrichMissingServices(accessories, function() {
          loading = false;
          render();
        });
        return;
      }
      render();
    }, function(e) {
      loading = false;
      bridgeError = String(e);
      accessories = null;
      render();
    });
  }

  // The current host already includes `services` in the list payload; this is
  // only a safety net for payloads that omit them (or accessories reached
  // through a category the host could not classify).
  function enrichMissingServices(list, done) {
    var pending = 0;
    for (var i = 0; i < list.length; i++) {
      (function(a) {
        if (!a.reachable) return;
        if (a.services && a.services.length) return;
        pending++;
        home().read({ id: a.id }).then(function(result) {
          var full = result && result.accessory;
          if (full && full.services) {
            a.services = full.services;
            log('enrich ' + a.name + ' category=' + a.category + ' services=[' +
                full.services.map(function(sv) { return sv.type; }).join(',') +
                ']');
          }
        }, function(e) {
          log('enrich ' + a.name + ' failed: ' + e);
        }).then(function() {
          if (--pending === 0) done();
        });
      })(list[i]);
    }
    if (pending === 0) done();
  }

  // --- endpoint model -------------------------------------------------------

  function hkType(x) { return String(x || '').toUpperCase(); }

  function charOf(svc, type) {
    var cs = (svc && svc.characteristics) || [];
    for (var i = 0; i < cs.length; i++) {
      if (hkType(cs[i].type) === type) return cs[i];
    }
    return null;
  }

  function numValue(c) {
    return c && typeof c.value === 'number' ? c.value : null;
  }

  function boolValue(c) {
    if (!c) return null;
    if (c.value === true || c.value === 1) return true;
    if (c.value === false || c.value === 0) return false;
    return null;
  }

  function isInputSourceService(svc) {
    var st = hkType(svc.type);
    if (st === HK_SVC_INPUT_SOURCE || st === HK_SVC_INPUT_SOURCE_ALT) return true;
    if (charOf(svc, HK_INPUT_TYPE)) return true;
    return !!charOf(svc, HK_IDENTIFIER) && /input/i.test(String(svc.name || ''));
  }

  // [{ svcIndex, name, identifier }] for every InputSource service.
  function inputServices(a) {
    var svcs = a.services || [];
    var out = [];
    for (var i = 0; i < svcs.length; i++) {
      var svc = svcs[i];
      if (!isInputSourceService(svc)) continue;
      var cn = charOf(svc, HK_CONFIGURED_NAME) || charOf(svc, HK_NAME_CHAR);
      var idc = charOf(svc, HK_IDENTIFIER);
      var name = (cn && typeof cn.value === 'string' && cn.value) ||
        svc.name || ('Input ' + (out.length + 1));
      out.push({
        svcIndex: i, name: String(name),
        svcName: svc.name || '', svcType: hkType(svc.type),
        identifier: idc ? idc.value : null,
      });
    }
    return out;
  }

  // A Television service is recognised structurally (Active +
  // ActiveIdentifier characteristics) and by type — Apple TV accessories vary.
  function isTelevisionService(a, svc) {
    if (hkType(svc.type) === HK_SVC_TELEVISION) return true;
    if (charOf(svc, HK_ACTIVE_ID)) return true;
    return !!charOf(svc, HK_ACTIVE) && inputServices(a).length > 0;
  }

  // One controllable endpoint per HomeKit service (plus a flat fallback when
  // the payload carries no services at all).
  function endpointsOf(a) {
    var svcs = a.services || [];
    var eps = [];
    for (var i = 0; i < svcs.length; i++) {
      var svc = svcs[i];
      var st = hkType(svc.type);
      var power = charOf(svc, HK_POWER);
      var active = charOf(svc, HK_ACTIVE);
      var bright = charOf(svc, HK_BRIGHTNESS);
      var hue = charOf(svc, HK_HUE);
      var sat = charOf(svc, HK_SATURATION);
      var ct = charOf(svc, HK_COLOR_TEMP);
      var curPos = charOf(svc, HK_CUR_POS);
      var tgtPos = charOf(svc, HK_TGT_POS);
      var tgtTemp = charOf(svc, HK_TGT_TEMP);
      var ep = {
        svcIndex: i, svcName: svc.name || '', svcType: st, svc: svc,
        kind: 'other',
      };
      if (isTelevisionService(a, svc)) {
        ep.kind = 'tv';
        ep.powerChar = active;
        ep.powerType = active ? HK_ACTIVE : null;
        ep.activeIdChar = charOf(svc, HK_ACTIVE_ID);
        ep.inputs = inputServices(a);
        eps.push(ep);
        continue;
      }
      if (isInputSourceService(svc)) continue; // rendered by its Television
      if (st === HK_SVC_LIGHTBULB || bright || hue || sat || ct) {
        if (!power && !bright && !hue && !sat && !ct) continue;
        ep.kind = 'light';
        ep.powerChar = power;
        ep.powerType = power ? HK_POWER : null;
        ep.brightness = bright;
        ep.hue = hue;
        ep.saturation = sat;
        ep.colorTemp = ct;
        eps.push(ep);
        continue;
      }
      if (st === HK_SVC_WINDOW_COVERING || st === HK_SVC_WINDOW || tgtPos ||
          curPos) {
        ep.kind = 'curtain';
        ep.currentPosition = curPos;
        ep.targetPosition = tgtPos;
        ep.targetPositionType = HK_TGT_POS;
        eps.push(ep);
        continue;
      }
      if (st === HK_SVC_THERMOSTAT || tgtTemp) {
        ep.kind = 'thermostat';
        ep.targetTemperature = tgtTemp;
        ep.currentTemperature = charOf(svc, HK_CUR_TEMP);
        eps.push(ep);
        continue;
      }
      if (power || active) {
        ep.kind = 'switch';
        ep.powerChar = power || active;
        ep.powerType = power ? HK_POWER : HK_ACTIVE;
        eps.push(ep);
        continue;
      }
      // Nothing controllable on this service (AccessoryInformation, labels…).
    }
    if (eps.length) return eps;
    return flatEndpoints(a);
  }

  // Fallback for payloads without service details (older bridge, or an
  // accessory whose services were not readable). Uses the flat list fields.
  function flatEndpoints(a) {
    var cat = hkType(a.category);
    if (cat === HK_SVC_WINDOW_COVERING || cat === HK_SVC_WINDOW) {
      return [{ kind: 'curtain', svcIndex: -1, svcName: '', svcType: '',
        svc: null, currentPosition: null, targetPosition: null,
        targetPositionType: HK_TGT_POS }];
    }
    if (typeof a.targetTemperature === 'number') {
      return [{ kind: 'thermostat', svcIndex: -1, svcName: '', svcType: '',
        svc: null, targetTemperature: { type: HK_TGT_TEMP,
          value: a.targetTemperature }, currentTemperature: null }];
    }
    if (a.isOn === null || a.isOn === undefined) return [];
    var isLight = a.category === 'lightbulb' ||
      typeof a.brightness === 'number';
    return [{
      kind: isLight ? 'light' : 'switch', svcIndex: -1, svcName: '',
      svcType: '', svc: null,
      powerChar: { type: HK_POWER, value: a.isOn }, powerType: HK_POWER,
      brightness: typeof a.brightness === 'number'
        ? { type: HK_BRIGHTNESS, value: a.brightness } : null,
      hue: null, saturation: null, colorTemp: null,
    }];
  }

  function findEndpoint(a, svcIndex) {
    var eps = endpointsOf(a);
    for (var i = 0; i < eps.length; i++) {
      if (eps[i].svcIndex === svcIndex) return eps[i];
    }
    return null;
  }

  function epOn(ep) { return boolValue(ep.powerChar); }

  function epBrightness(ep) {
    var v = numValue(ep.brightness);
    return v === null ? null : Math.round(v);
  }

  function curtainPosition(ep, a) {
    var v = numValue(ep.currentPosition);
    if (v === null) v = numValue(ep.targetPosition);
    if (v === null && a && typeof a.__position === 'number') v = a.__position;
    return v === null ? null : Math.round(v);
  }

  function positionText(pos) {
    if (pos === null) return 'Position unknown';
    if (pos <= 0) return 'Closed';
    if (pos >= 100) return 'Open';
    return pos + '% open';
  }

  // Short per-endpoint state used in summaries and exportState.
  function epShort(a, ep) {
    if (ep.kind === 'curtain') return positionText(curtainPosition(ep, a));
    if (ep.kind === 'thermostat') {
      var tt = numValue(ep.targetTemperature);
      return tt === null ? 'unknown' : tt.toFixed(1) + '°C';
    }
    var on = epOn(ep);
    var state = on === null ? 'unknown' : (on ? 'on' : 'off');
    if (ep.kind === 'tv') {
      var input = activeInputName(ep);
      if (on === true && input) state += ' · ' + input;
      return state;
    }
    var b = epBrightness(ep);
    if (b !== null) state += ' · ' + b + '%';
    return state;
  }

  function activeInputName(ep) {
    var active = ep.activeIdChar ? ep.activeIdChar.value : null;
    var inputs = ep.inputs || [];
    for (var i = 0; i < inputs.length; i++) {
      if (inputs[i].identifier !== null &&
          String(inputs[i].identifier) === String(active)) return inputs[i].name;
    }
    return null;
  }

  function epLabel(a, ep) {
    var name = ep.svcName;
    if (name && name !== a.name) return name;
    if (ep.kind === 'light') return 'Light';
    if (ep.kind === 'curtain') return 'Covering';
    if (ep.kind === 'tv') return 'Television';
    if (ep.kind === 'thermostat') return 'Thermostat';
    return 'Switch ' + (ep.svcIndex + 1);
  }

  function accessoryStatus(a, eps) {
    var parts = [];
    if (!a.reachable) parts.push('Unreachable');
    if (eps.length > 1) {
      var bits = [];
      for (var i = 0; i < eps.length; i++) {
        bits.push(epLabel(a, eps[i]) + ' ' + epShort(a, eps[i]));
      }
      parts.push(bits.join(' · '));
      return parts.join(' · ');
    }
    if (eps.length === 1) {
      parts.push(epShort(a, eps[0]));
      return parts.join(' · ');
    }
    if (parts.length) return parts.join(' · ');
    // Unknown categories arrive as raw HomeKit UUIDs — never show those.
    var cat = String(a.category || '');
    return /^[0-9A-Fa-f-]{30,}$/.test(cat) ? 'Accessory' : (cat || 'Accessory');
  }

  function accessoryIndex(a) {
    for (var i = 0; i < (accessories || []).length; i++) {
      if (accessories[i] === a) return i;
    }
    return -1;
  }

  function findAccessory(id) {
    for (var i = 0; i < (accessories || []).length; i++) {
      if (accessories[i].id === id) return accessories[i];
    }
    return null;
  }

  // Re-derives the flat convenience fields from the per-service
  // characteristics so the rest of the widget (and exportState) stay truthful
  // after a write.
  function refreshFlat(a) {
    var svcs = a.services || [];
    if (!svcs.length) return;
    var sawOn = false, sawB = false, sawT = false;
    for (var i = 0; i < svcs.length; i++) {
      if (!sawOn) {
        var p = charOf(svcs[i], HK_POWER);
        if (p) { a.isOn = boolValue(p); sawOn = true; }
      }
      if (!sawB) {
        var b = charOf(svcs[i], HK_BRIGHTNESS);
        if (b) { a.brightness = numValue(b); sawB = true; }
      }
      if (!sawT) {
        var tt = charOf(svcs[i], HK_TGT_TEMP);
        if (tt) { a.targetTemperature = numValue(tt); sawT = true; }
      }
    }
  }

  // Applies a written value to the local copy: the real characteristic when
  // the endpoint has service details, else the flat list fields.
  function patchEndpoint(a, ep, type, value) {
    var svc = ep && ep.svc;
    if (svc) {
      var c = charOf(svc, type);
      if (c) c.value = value;
      refreshFlat(a);
      return;
    }
    if (type === HK_POWER || type === HK_ACTIVE) a.isOn = value;
    else if (type === HK_BRIGHTNESS) a.brightness = value;
    else if (type === HK_TGT_TEMP) a.targetTemperature = value;
    else if (type === HK_TGT_POS) a.__position = value;
  }

  // --- bridge writes --------------------------------------------------------

  // Writes one characteristic on one endpoint. `serviceIndex`/`serviceName`/
  // `serviceType` address the service inside a multi-service accessory; the
  // current host ignores them, the upcoming host card uses them.
  function writeChar(a, ep, charType, value) {
    var api = home();
    var args = { id: a.id, type: charType, value: value,
      name: a.name, room: a.room };
    if (ep && typeof ep.svcIndex === 'number' && ep.svcIndex >= 0) {
      args.serviceIndex = ep.svcIndex;
      if (ep.svcName) args.serviceName = ep.svcName;
      if (ep.svcType) args.serviceType = ep.svcType;
    }
    if (typeof api.write === 'function') return api.write(args);
    // Bridge without write(): fall back to the thin aliases.
    if (charType === HK_POWER) {
      return api.setPower({ id: a.id, on: value === true || value === 1,
        name: a.name, room: a.room });
    }
    if (charType === HK_BRIGHTNESS) {
      return api.setBrightness({ id: a.id, value: value, name: a.name,
        room: a.room });
    }
    if (charType === HK_TGT_TEMP) {
      return api.setTemperature({ id: a.id, celsius: value, name: a.name,
        room: a.room });
    }
    return Promise.resolve({ __error: 'write() is not available here' });
  }

  // Runs bridge writes sequentially; on success applies patch() to the local
  // accessory copy, on failure shows the bridge error as a notice.
  function runWrites(calls, patch) {
    notice = null;
    var i = 0;
    function step() {
      if (i >= calls.length) return Promise.resolve();
      var fn = calls[i++];
      return Promise.resolve().then(function() { return fn(); })
        .then(function(result) {
          if (result && result.__error) {
            throw new Error(String(result.__error));
          }
          return step();
        });
    }
    return step().then(function() {
      if (patch) patch();
      render();
    }, function(e) {
      notice = String(e && e.message ? e.message : e);
      render();
    });
  }

  // --- shared UI bits ------------------------------------------------------

  function bridgeCard(connected) {
    var children = [
      { type: 'icon',
        name: loading ? 'refresh' : connected ? 'check_circle' : 'info',
        color: loading ? t.muted : connected ? '#22c55e' : '#f59e0b',
        size: 26 },
      { type: 'sizedBox', width: 10 },
      { type: 'expanded', child: {
        type: 'column', crossAxisAlignment: 'start', children: [
          { type: 'text',
            data: loading ? 'Checking the HomeKit bridge…'
              : connected
                ? 'HomeKit connected' +
                  (homes && homes.length
                    ? ' — ' + homes.map(function(h) { return h.name; })
                        .join(', ')
                    : '')
              : 'HomeKit bridge not available',
            style: { color: t.text, fontSize: 13, fontWeight: 'w600' } },
          bridgeError
            ? { type: 'padding', padding: [0, 2, 0, 0], child: {
                type: 'text', data: bridgeError,
                style: { color: t.muted, fontSize: 10 } } }
            : { type: 'sizedBox', height: 0 },
        ] } },
    ];
    if (!loading) {
      children.push({
        type: 'textButton', text: connected ? 'Refresh' : 'Retry',
        onTap: 'retry' });
    }
    return {
      type: 'padding', padding: [16, 12, 16, 4], child: {
        type: 'container',
        padding: [12, 12, 12, 12],
        decoration: {
          color: t.surface, borderRadius: 12,
          border: {
            color: loading ? t.border : connected ? '#22c55e' : '#f59e0b',
            width: 1 },
        },
        child: { type: 'row', crossAxisAlignment: 'center',
          children: children },
      },
    };
  }

  function noticeCard() {
    if (!notice) return null;
    return {
      type: 'padding', padding: [16, 4, 16, 4], child: {
        type: 'container',
        padding: [10, 8, 10, 8],
        decoration: { color: '#f43f5e11', borderRadius: 10,
          border: { color: '#f43f5e', width: 1 } },
        child: { type: 'text', data: notice,
          style: { color: '#f43f5e', fontSize: 11 } },
      },
    };
  }

  function stepButton(label, action, enabled) {
    return {
      type: 'inkWell', onTap: enabled ? action : null, borderRadius: 8,
      child: { type: 'container',
        width: 28, height: 28, alignment: 'center',
        decoration: { color: t.bg, borderRadius: 8,
          border: { color: t.border, width: 1 } },
        child: { type: 'text', data: label,
          style: { color: enabled ? t.text : t.muted, fontSize: 14,
            fontWeight: 'w700' } } },
    };
  }

  // Pill control (curtain presets, TV inputs, color-temperature presets).
  // `active` marks the currently selected option (accent border + text).
  function pillButton(label, action, enabled, active) {
    var bg = active ? (t.surfaceAlt || t.surface || t.bg) : t.bg;
    return {
      type: 'inkWell', onTap: enabled ? action : null, borderRadius: 8,
      child: { type: 'container',
        padding: [8, 5, 8, 5],
        decoration: { color: bg, borderRadius: 8,
          border: { color: active ? t.accent : t.border,
            width: active ? 2 : 1 } },
        child: { type: 'text', data: label,
          style: { color: enabled ? (active ? t.accent : t.text) : t.muted,
            fontSize: 11, fontWeight: 'w600' } } },
    };
  }

  function hsvHex(h, s, v) {
    var hh = ((h % 360) + 360) % 360;
    var c = v * s;
    var x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
    var m = v - c;
    var r = 0, g = 0, b = 0;
    if (hh < 60) { r = c; g = x; }
    else if (hh < 120) { r = x; g = c; }
    else if (hh < 180) { g = c; b = x; }
    else if (hh < 240) { g = x; b = c; }
    else if (hh < 300) { r = x; b = c; }
    else { r = c; b = x; }
    function hex(x1) {
      var n = Math.round((x1 + m) * 255);
      if (n < 0) n = 0;
      if (n > 255) n = 255;
      var s1 = n.toString(16);
      return s1.length < 2 ? '0' + s1 : s1;
    }
    return '#' + hex(r) + hex(g) + hex(b);
  }

  // --- real accessory cards -------------------------------------------------

  function accessoryIcon(a, eps) {
    var ep = eps && eps.length ? eps[0] : null;
    if (ep && ep.kind === 'curtain') {
      var pos = curtainPosition(ep, a);
      return { name: 'unfold_more', color: pos !== null && pos > 0
        ? '#22c55e' : t.muted };
    }
    if (ep && ep.kind === 'tv') {
      // 'tv'/'check_circle' are not in the runtime icon map (they fall back to
      // Icons.widgets) — 'play_arrow' is a real entry.
      return { name: epOn(ep) === true ? 'play_arrow' : 'pause',
        color: epOn(ep) === true ? '#22c55e' : t.muted };
    }
    if (ep && ep.kind === 'thermostat') {
      return { name: 'thermostat', color: '#0ea5e9' };
    }
    if (a.category === 'lock') {
      return { name: 'lock', color: a.isOn ? '#22c55e' : '#f43f5e' };
    }
    if (a.category === 'lightbulb' || (ep && ep.kind === 'light')) {
      var on = ep ? epOn(ep) : a.isOn;
      return { name: 'wb_sunny', color: on === true ? '#fbbf24' : t.muted };
    }
    return { name: 'power_settings_new',
      color: ep && epOn(ep) === true ? '#22c55e' : t.muted };
  }

  function actionId(op, aIdx, ep, arg) {
    var id = op + '_' + aIdx + '_' + (ep ? ep.svcIndex : -1);
    return arg === undefined || arg === null ? id : id + '_' + arg;
  }

  function powerControl(aIdx, ep, on, enabled) {
    return {
      type: 'inkWell', onTap: enabled ? actionId('pwr', aIdx, ep) : null,
      borderRadius: 8,
      child: { type: 'container',
        padding: [10, 5, 10, 5],
        decoration: { color: t.bg, borderRadius: 8,
          border: { color: t.border, width: 1 } },
        child: { type: 'text', data: on === true ? 'Turn off' : 'Turn on',
          style: { color: enabled ? t.accent : t.muted, fontSize: 11,
            fontWeight: 'w600' } } } };
  }

  function brightnessControl(aIdx, ep, enabled) {
    var b = epBrightness(ep);
    return {
      type: 'row', crossAxisAlignment: 'center', children: [
        { type: 'expanded', child: {
          type: 'slider', value: b === null ? 0 : b, min: 0, max: 100,
          color: t.accent,
          onChange: enabled ? actionId('brt', aIdx, ep) : null } },
        { type: 'sizedBox', width: 8 },
        { type: 'text', data: b === null ? '—' : b + '%',
          style: { color: t.text, fontSize: 10, fontWeight: 'w600' } },
      ],
    };
  }

  function colorControls(aIdx, ep, enabled) {
    var curHue = numValue(ep.hue);
    var curSat = numValue(ep.saturation);
    var items = [];
    for (var i = 0; i < COLOR_PRESETS.length; i++) {
      (function(preset, idx) {
        var active = curHue !== null && curSat !== null &&
          Math.abs(curHue - preset.hue) < 14 &&
          Math.abs(curSat - preset.sat) < 25;
        items.push({
          type: 'inkWell',
          onTap: enabled ? actionId('col', aIdx, ep, idx) : null,
          borderRadius: 12,
          child: { type: 'container', width: 24, height: 24,
            decoration: {
              color: hsvHex(preset.hue, preset.sat / 100, 1),
              borderRadius: 12,
              border: { color: active ? t.text : t.border,
                width: active ? 2 : 1 } } },
        });
      })(COLOR_PRESETS[i], i);
    }
    return { type: 'wrap', spacing: 6, runSpacing: 6, children: items };
  }

  function colorTempControls(aIdx, ep, enabled) {
    var cur = numValue(ep.colorTemp);
    var items = [];
    for (var i = 0; i < COLOR_TEMPS.length; i++) {
      var preset = COLOR_TEMPS[i];
      var active = cur !== null && Math.abs(cur - preset.mired) < 40;
      items.push(pillButton(preset.name,
        actionId('ctp', aIdx, ep, i), enabled, active));
    }
    return { type: 'wrap', spacing: 6, runSpacing: 6, children: items };
  }

  function curtainControls(aIdx, ep, enabled) {
    return {
      type: 'wrap', spacing: 6, runSpacing: 6, alignment: 'end',
      children: [
        pillButton('Open', actionId('cov', aIdx, ep, 100), enabled, false),
        pillButton('50%', actionId('cov', aIdx, ep, 50), enabled, false),
        pillButton('Close', actionId('cov', aIdx, ep, 0), enabled, false),
      ],
    };
  }

  function tvControls(aIdx, ep, enabled) {
    var out = [];
    var items = [];
    var inputs = ep.inputs || [];
    var activeId = ep.activeIdChar ? ep.activeIdChar.value : null;
    for (var i = 0; i < inputs.length; i++) {
      var input = inputs[i];
      if (!ep.activeIdChar || input.identifier === null ||
          input.identifier === undefined) continue;
      var active = activeId !== null &&
        String(activeId) === String(input.identifier);
      items.push(pillButton(input.name,
        actionId('tvs', aIdx, ep, input.svcIndex), enabled, active));
    }
    if (items.length) {
      out.push({ type: 'wrap', spacing: 6, runSpacing: 6, children: items });
    }
    return out;
  }

  function labeledRow(label, stateText, control) {
    return { type: 'row', crossAxisAlignment: 'center', children: [
      { type: 'expanded', child: {
        type: 'column', crossAxisAlignment: 'start', children: [
          { type: 'text', data: label,
            style: { color: t.text, fontSize: 11, fontWeight: 'w600' },
            maxLines: 1, overflow: 'ellipsis' },
          { type: 'text', data: stateText,
            style: { color: t.muted, fontSize: 10 },
            maxLines: 1, overflow: 'ellipsis' },
        ] } },
      { type: 'sizedBox', width: 8 },
      control,
    ] };
  }

  function endpointBlock(a, aIdx, ep, showLabel, enabled) {
    var out = [];
    var on = epOn(ep);
    if (ep.kind === 'switch' || ep.kind === 'tv') {
      var control = powerControl(aIdx, ep, on, enabled);
      if (showLabel) {
        out.push(labeledRow(epLabel(a, ep), epShort(a, ep), control));
      } else {
        out.push({ type: 'row', mainAxisAlignment: 'end',
          crossAxisAlignment: 'center', children: [control] });
      }
      if (ep.kind === 'tv') out = out.concat(tvControls(aIdx, ep, enabled));
      return out;
    }
    if (ep.kind === 'curtain') {
      var pos = curtainPosition(ep, a);
      if (showLabel) {
        out.push({ type: 'row', crossAxisAlignment: 'center', children: [
          { type: 'expanded', child: {
            type: 'text', data: epLabel(a, ep),
            style: { color: t.text, fontSize: 11, fontWeight: 'w600' },
            maxLines: 1, overflow: 'ellipsis' } },
          { type: 'text', data: positionText(pos),
            style: { color: t.muted, fontSize: 10 } },
        ] });
      } else {
        out.push({ type: 'row', crossAxisAlignment: 'center', children: [
          { type: 'expanded', child: {
            type: 'text', data: positionText(pos),
            style: { color: pos !== null && pos > 0 ? '#22c55e' : t.muted,
              fontSize: 12, fontWeight: 'w700' } } },
        ] });
      }
      out.push(curtainControls(aIdx, ep, enabled));
      return out;
    }
    if (ep.kind === 'thermostat') {
      var tt = numValue(ep.targetTemperature);
      var tempRow = { type: 'row', mainAxisAlignment: 'spaceBetween',
        crossAxisAlignment: 'center', children: [
          { type: 'text',
            data: tt === null ? '—' : tt.toFixed(1) + '°C',
            style: { color: '#0ea5e9', fontSize: 15, fontWeight: 'w700' } },
          { type: 'row', mainAxisSize: 'min', children: [
            stepButton('−', actionId('tstep', aIdx, ep, 'dn'), enabled),
            { type: 'sizedBox', width: 6 },
            stepButton('+', actionId('tstep', aIdx, ep, 'up'), enabled),
          ] },
        ] };
      if (showLabel) {
        out.push({ type: 'row', crossAxisAlignment: 'center', children: [
          { type: 'text', data: epLabel(a, ep),
            style: { color: t.text, fontSize: 11, fontWeight: 'w600' },
            maxLines: 1, overflow: 'ellipsis' },
        ] });
      }
      out.push(tempRow);
      return out;
    }
    // light
    if (showLabel) {
      out.push({ type: 'row', crossAxisAlignment: 'center', children: [
        { type: 'expanded', child: {
          type: 'text', data: epLabel(a, ep),
          style: { color: t.text, fontSize: 11, fontWeight: 'w600' },
          maxLines: 1, overflow: 'ellipsis' } },
        { type: 'text', data: epShort(a, ep),
          style: { color: t.muted, fontSize: 10 } },
      ] });
    }
    if (ep.brightness) out.push(brightnessControl(aIdx, ep, enabled));
    if (ep.hue && ep.saturation) {
      out.push(colorControls(aIdx, ep, enabled));
    }
    if (ep.colorTemp) out.push(colorTempControls(aIdx, ep, enabled));
    if (ep.powerChar) {
      out.push({ type: 'row', mainAxisAlignment: 'end',
        crossAxisAlignment: 'center', children: [
          powerControl(aIdx, ep, on, enabled) ] });
    }
    return out;
  }

  function accessoryCard(a, aIdx) {
    var eps = endpointsOf(a);
    var enabled = !!a.reachable;
    var icon = accessoryIcon(a, eps);
    var children = [
      { type: 'row', crossAxisAlignment: 'center', children: [
        { type: 'container',
          width: 34, height: 34, alignment: 'center',
          decoration: { color: t.bg, borderRadius: 17 },
          child: { type: 'icon', name: icon.name, color: icon.color,
            size: 18 } },
        { type: 'sizedBox', width: 8 },
        { type: 'expanded', child: {
          type: 'column', crossAxisAlignment: 'start', children: [
            { type: 'text', data: a.name,
              style: { color: t.text, fontSize: 13, fontWeight: 'w600' },
              maxLines: 1, overflow: 'ellipsis' },
            { type: 'text', data: accessoryStatus(a, eps),
              style: { color: a.reachable ? t.muted : '#f43f5e',
                fontSize: 10 },
              maxLines: 1, overflow: 'ellipsis' },
          ] } },
      ] },
    ];
    var multi = eps.length > 1;
    for (var i = 0; i < eps.length; i++) {
      var block = endpointBlock(a, aIdx, eps[i], multi, enabled);
      if (!block.length) continue;
      children.push({ type: 'sizedBox', height: 8 });
      children = children.concat(block);
    }
    return {
      type: 'container',
      padding: [12, 12, 12, 12],
      decoration: {
        color: t.surface, borderRadius: 12,
        border: { color: t.border, width: 1 },
      },
      child: { type: 'column', crossAxisAlignment: 'stretch',
        children: children },
    };
  }

  function roomSection(homeName, room, items, live) {
    var rows = [
      { type: 'padding', padding: [16, 10, 16, 6], child: {
        type: 'row', crossAxisAlignment: 'center', children: [
          { type: 'expanded', child: {
            type: 'text',
            data: room + (homeName ? ' · ' + homeName : ''),
            style: { color: t.text, fontSize: 13, fontWeight: 'w700' } } },
          live ? { type: 'container',
            padding: [6, 3, 6, 3],
            decoration: { color: '#22c55e22', borderRadius: 6,
              border: { color: '#22c55e', width: 1 } },
            child: { type: 'text', data: 'LIVE',
              style: { color: '#22c55e', fontSize: 9, fontWeight: 'w700',
                letterSpacing: 1 } } }
          : { type: 'sizedBox', height: 0 },
        ] } },
    ];
    for (var i = 0; i < items.length; i += 2) {
      var a0 = items[i];
      var a1 = items[i + 1];
      var rowChildren = [
        { type: 'expanded', child: accessoryCard(a0, accessoryIndex(a0)) },
        { type: 'sizedBox', width: 8 },
      ];
      rowChildren.push(a1
        ? { type: 'expanded', child: accessoryCard(a1, accessoryIndex(a1)) }
        : { type: 'expanded', child: { type: 'sizedBox', height: 1 } });
      rows.push({
        type: 'padding', padding: [16, 4, 16, 4], child: {
          type: 'row', crossAxisAlignment: 'start', children: rowChildren },
      });
    }
    return rows;
  }

  // Groups accessories by home → room, preserving the bridge order.
  function realSections() {
    var order = [];
    var byKey = {};
    for (var i = 0; i < accessories.length; i++) {
      var a = accessories[i];
      var key = (a.homeName || '') + '' + (a.room || '');
      if (!byKey[key]) {
        byKey[key] = { homeName: a.homeName, room: a.room, items: [] };
        order.push(key);
      }
      byKey[key].items.push(a);
    }
    var out = [];
    for (var j = 0; j < order.length; j++) {
      var section = byKey[order[j]];
      out = out.concat(
        roomSection(section.homeName, section.room || 'Room', section.items,
          j === 0));
    }
    return out;
  }

  // --- demo panel (fallback) -------------------------------------------------

  function deviceIcon(d) {
    if (d.type === 'light') {
      return { name: 'wb_sunny', color: d.on ? '#fbbf24' : t.muted };
    }
    if (d.type === 'thermostat') return { name: 'thermostat', color: '#0ea5e9' };
    if (d.type === 'curtain') {
      return { name: 'unfold_more',
        color: d.position > 0 ? '#22c55e' : t.muted };
    }
    return { name: 'lock', color: d.locked ? '#22c55e' : '#f43f5e' };
  }

  function demoStatusText(d) {
    if (d.type === 'light') return d.on ? 'On' : 'Off';
    if (d.type === 'thermostat') return d.temp.toFixed(1) + '°C';
    if (d.type === 'curtain') return positionText(d.position);
    return d.locked ? 'Locked' : 'Unlocked';
  }

  function demoStatusColor(d) {
    if (d.type === 'light') return d.on ? '#fbbf24' : t.muted;
    if (d.type === 'thermostat') return '#0ea5e9';
    if (d.type === 'curtain') return d.position > 0 ? '#22c55e' : t.muted;
    return d.locked ? '#22c55e' : '#f43f5e';
  }

  function demoDeviceCard(d) {
    var icon = deviceIcon(d);
    var children = [
      { type: 'row', crossAxisAlignment: 'center', children: [
        { type: 'container',
          width: 34, height: 34, alignment: 'center',
          decoration: { color: t.bg, borderRadius: 17 },
          child: { type: 'icon', name: icon.name, color: icon.color,
            size: 18 } },
        { type: 'sizedBox', width: 8 },
        { type: 'expanded', child: {
          type: 'column', crossAxisAlignment: 'start', children: [
            { type: 'text', data: d.name,
              style: { color: t.text, fontSize: 13, fontWeight: 'w600' },
              maxLines: 1, overflow: 'ellipsis' },
            { type: 'text', data: d.room,
              style: { color: t.muted, fontSize: 10 } },
          ] } },
      ] },
      { type: 'sizedBox', height: 8 },
    ];
    if (d.type === 'curtain') {
      children.push({
        type: 'row', mainAxisAlignment: 'spaceBetween',
        crossAxisAlignment: 'center', children: [
          { type: 'text', data: demoStatusText(d),
            style: { color: demoStatusColor(d), fontSize: 14,
              fontWeight: 'w700' } },
          { type: 'row', mainAxisSize: 'min', children: [
            pillButton('Open', 'democurtain_' + d.id + '_100', true, false),
            { type: 'sizedBox', width: 6 },
            pillButton('50%', 'democurtain_' + d.id + '_50', true, false),
            { type: 'sizedBox', width: 6 },
            pillButton('Close', 'democurtain_' + d.id + '_0', true, false),
          ] },
        ] });
    } else if (d.type === 'thermostat') {
      children.push({
        type: 'row', mainAxisAlignment: 'spaceBetween',
        crossAxisAlignment: 'center', children: [
          { type: 'text', data: demoStatusText(d),
            style: { color: demoStatusColor(d), fontSize: 16,
              fontWeight: 'w700' } },
          { type: 'row', mainAxisSize: 'min', children: [
            stepButton('−', 'temp_down', true),
            { type: 'sizedBox', width: 6 },
            stepButton('+', 'temp_up', true),
          ] },
        ] });
    } else {
      children.push({
        type: 'row', mainAxisAlignment: 'spaceBetween',
        crossAxisAlignment: 'center', children: [
          { type: 'text', data: demoStatusText(d),
            style: { color: demoStatusColor(d), fontSize: 14,
              fontWeight: 'w700' } },
          { type: 'inkWell', onTap: 'toggle_' + d.id, borderRadius: 8,
            child: { type: 'container',
              padding: [10, 5, 10, 5],
              decoration: { color: t.bg, borderRadius: 8,
                border: { color: t.border, width: 1 } },
              child: { type: 'text',
                data: d.type === 'lock'
                  ? (d.locked ? 'Unlock' : 'Lock')
                  : (d.on ? 'Turn off' : 'Turn on'),
                style: { color: t.accent, fontSize: 11,
                  fontWeight: 'w600' } } } },
        ] });
    }
    return {
      type: 'container',
      padding: [12, 12, 12, 12],
      decoration: {
        color: t.surface, borderRadius: 12,
        border: { color: t.border, width: 1 },
      },
      child: { type: 'column', crossAxisAlignment: 'stretch',
        children: children },
    };
  }

  function demoBanner() {
    return {
      type: 'padding', padding: [16, 10, 16, 6], child: {
        type: 'row', crossAxisAlignment: 'center', children: [
          { type: 'expanded', child: {
            type: 'text', data: 'My devices',
            style: { color: t.text, fontSize: 13, fontWeight: 'w700' } } },
          { type: 'container',
            padding: [6, 3, 6, 3],
            decoration: { color: '#f59e0b22', borderRadius: 6,
              border: { color: '#f59e0b', width: 1 } },
            child: { type: 'text', data: 'DEMO — LOCAL STATE ONLY',
              style: { color: '#f59e0b', fontSize: 9, fontWeight: 'w700',
                letterSpacing: 1 } } },
        ] },
    };
  }

  function demoGrid() {
    var rows = [];
    for (var i = 0; i < devices.length; i += 2) {
      // odd device counts leave an empty half-row (an unguarded
      // demoDeviceCard(undefined) crashed the whole panel)
      rows.push({
        type: 'padding', padding: [16, 4, 16, 4], child: {
          type: 'row', crossAxisAlignment: 'start', children: [
            { type: 'expanded', child: demoDeviceCard(devices[i]) },
            { type: 'sizedBox', width: 8 },
            devices[i + 1]
              ? { type: 'expanded', child: demoDeviceCard(devices[i + 1]) }
              : { type: 'expanded', child: { type: 'sizedBox', height: 1 } },
          ] },
      });
    }
    return rows;
  }

  // --- exportState ----------------------------------------------------------

  function endpointState(a, ep) {
    var out = {
      kind: ep.kind,
      label: epLabel(a, ep),
      serviceIndex: ep.svcIndex,
      serviceName: ep.svcName,
      serviceType: ep.svcType,
      state: epShort(a, ep),
    };
    if (ep.powerChar) out.on = epOn(ep);
    if (ep.kind === 'light') {
      if (ep.brightness) out.brightness = epBrightness(ep);
      if (ep.hue) out.hue = numValue(ep.hue);
      if (ep.saturation) out.saturation = numValue(ep.saturation);
      if (ep.colorTemp) out.colorTemp = numValue(ep.colorTemp);
    }
    if (ep.kind === 'curtain') out.position = curtainPosition(ep, a);
    if (ep.kind === 'thermostat') {
      out.targetTemperature = numValue(ep.targetTemperature);
    }
    if (ep.kind === 'tv') {
      out.activeIdentifier = ep.activeIdChar ? ep.activeIdChar.value : null;
      out.inputs = (ep.inputs || []).map(function(input) {
        return { name: input.name, identifier: input.identifier,
          serviceIndex: input.svcIndex };
      });
    }
    return out;
  }

  function accessoryState(a) {
    var eps = endpointsOf(a);
    return {
      id: a.id, name: a.name, room: a.room, category: a.category,
      status: accessoryStatus(a, eps),
      endpoints: eps.map(function(ep) { return endpointState(a, ep); }),
    };
  }

  // --- render ---------------------------------------------------------------

  function render() {
    if (!bridgeAvailable()) { renderBridgeStub(); return; }
    if (!devices) return;
    var real = !loading && !bridgeError && !!accessories;
    var children = [
      { type: 'padding', padding: [16, 12, 16, 4], child: {
        type: 'row', crossAxisAlignment: 'center', children: [
          { type: 'icon', name: 'home', color: '#f59e0b', size: 20 },
          { type: 'sizedBox', width: 8 },
          { type: 'text', data: 'Home',
            style: { color: t.text, fontSize: 16, fontWeight: 'w700' } },
        ] } },
      bridgeCard(real),
    ];
    var note = noticeCard();
    if (note) children.push(note);
    if (real && activity.length) {
      var lines = [];
      for (var ai = 0; ai < activity.length && ai < 4; ai++) {
        var ev = activity[ai];
        lines.push({ type: 'padding', padding: [0, 2, 0, 2], child: {
          type: 'row', crossAxisAlignment: 'center', children: [
            { type: 'text', data: fmtTime(ev.at),
              style: { color: t.muted, fontSize: 10 } },
            { type: 'sizedBox', width: 8 },
            { type: 'expanded', child: {
              type: 'text', data: ev.name + ' — ' + ev.action,
              style: { color: t.text, fontSize: 11 },
              maxLines: 1, overflow: 'ellipsis' } },
          ] } });
      }
      children.push({
        type: 'padding', padding: [16, 10, 16, 6], child: {
          type: 'container',
          padding: [12, 12, 12, 12],
          decoration: { color: t.surface, borderRadius: 12,
            border: { color: t.border, width: 1 } },
          child: { type: 'column', crossAxisAlignment: 'stretch', children: [
            { type: 'text', data: 'Recent activity',
              style: { color: t.muted, fontSize: 10, fontWeight: 'w700',
                letterSpacing: 1 } },
            { type: 'sizedBox', height: 6 },
          ].concat(lines) },
        } });
    }
    if (real) {
      if (accessories.length) {
        children = children.concat(realSections());
      } else {
        children.push({
          type: 'padding', padding: [16, 10, 16, 6], child: {
            type: 'container',
            padding: [16, 14, 16, 14],
            decoration: { color: t.surface, borderRadius: 12,
              border: { color: t.border, width: 1 } },
            child: { type: 'text',
              data: 'No accessories found in your home.',
              style: { color: t.muted, fontSize: 12, textAlign: 'center' } },
          },
        });
      }
    } else if (!loading) {
      // Honest fallback: the bridge is unavailable, so show the demo panel
      // with clearly-labeled local-only devices.
      children.push(demoBanner());
      children = children.concat(demoGrid());
      children.push({
        type: 'padding', padding: [16, 8, 16, 16], child: {
          type: 'text',
          data: 'Demo devices — toggles are stored locally in this app only. ' +
            'On iOS with home access granted, your real HomeKit accessories ' +
            'appear here instead.',
          style: { color: t.muted, fontSize: 10, textAlign: 'center' } },
      });
    }
    jsr.render({ type: 'listView', shrinkWrap: false, children: children });
    jsr.exportState({
      loading: loading,
      bridgeAvailable: real,
      bridgeError: bridgeError,
      demoData: !loading && !real,
      notice: notice,
      accessoryCount: real ? accessories.length : 0,
      accessories: real ? accessories.map(accessoryState) : null,
      devices: !real && devices ? devices.map(function(d) {
        return { id: d.id, type: d.type, status: demoStatusText(d) };
      }) : null,
    });
  }

  // --- events ---------------------------------------------------------------

  var sliderTimers = {};
  var sliderPending = {};

  // Brightness sliders fire on every drag tick: patch the UI immediately and
  // write to the bridge after a short quiet period.
  function queueBrightness(key, a, ep, value) {
    sliderPending[key] = { a: a, ep: ep, value: value };
    if (sliderTimers[key]) clearTimeout(sliderTimers[key]);
    sliderTimers[key] = setTimeout(function() {
      sliderTimers[key] = null;
      var p = sliderPending[key];
      if (!p) return;
      log('brightness: ' + p.a.name + ' -> ' + p.value + '%');
      runWrites(
        [function() { return writeChar(p.a, p.ep, HK_BRIGHTNESS, p.value); }],
        function() { logActivity(p.a.name, 'Brightness ' + p.value + '%'); });
    }, 150);
  }

  function firstEndpoint(a, kind) {
    var eps = endpointsOf(a);
    for (var i = 0; i < eps.length; i++) {
      if (!kind || eps[i].kind === kind) return eps[i];
    }
    return null;
  }

  function handleRealEvent(actionId, payload) {
    var parts = String(actionId || '').split('_');
    var op = parts[0];
    var indexed = op === 'pwr' || op === 'brt' || op === 'col' ||
      op === 'ctp' || op === 'cov' || op === 'tvs' || op === 'tstep';
    if (indexed) {
      var a = (accessories || [])[Number(parts[1])];
      if (!a || !a.reachable) return;
      var ep = findEndpoint(a, Number(parts[2]));
      if (!ep || !ep.kind) return;
      var label = epLabel(a, ep);

      if (op === 'pwr') {
        if (!ep.powerType) return;
        var next = epOn(ep) !== true;
        log('power ' + a.name + '[' + label + '] -> ' + next);
        runWrites([function() {
          return writeChar(a, ep, ep.powerType, next);
        }], function() {
          patchEndpoint(a, ep, ep.powerType, next);
          logActivity(a.name, label + (next ? ' on' : ' off'));
        });
        return;
      }

      if (op === 'brt') {
        if (!ep.brightness) return;
        var raw = payload && typeof payload.value === 'number'
          ? payload.value : null;
        if (raw === null) return;
        var value = Math.max(0, Math.min(100, Math.round(raw)));
        patchEndpoint(a, ep, HK_BRIGHTNESS, value);
        render(); // optimistic — keeps the slider thumb smooth while dragging
        queueBrightness('brt_' + parts[1] + '_' + ep.svcIndex, a, ep, value);
        return;
      }

      if (op === 'col') {
        var preset = COLOR_PRESETS[Number(parts[3])];
        if (!preset || !ep.hue || !ep.saturation) return;
        log('color ' + a.name + '[' + label + '] -> ' + preset.name);
        runWrites([
          function() { return writeChar(a, ep, HK_HUE, preset.hue); },
          function() { return writeChar(a, ep, HK_SATURATION, preset.sat); },
        ], function() {
          patchEndpoint(a, ep, HK_HUE, preset.hue);
          patchEndpoint(a, ep, HK_SATURATION, preset.sat);
          logActivity(a.name, 'Color ' + preset.name);
        });
        return;
      }

      if (op === 'ctp') {
        var ctp = COLOR_TEMPS[Number(parts[3])];
        if (!ctp || !ep.colorTemp) return;
        log('color temp ' + a.name + '[' + label + '] -> ' + ctp.mired);
        runWrites([function() {
          return writeChar(a, ep, HK_COLOR_TEMP, ctp.mired);
        }], function() {
          patchEndpoint(a, ep, HK_COLOR_TEMP, ctp.mired);
          logActivity(a.name, 'Color ' + ctp.name);
        });
        return;
      }

      if (op === 'cov') {
        var pos = Number(parts[3]);
        if (isNaN(pos) || ep.kind !== 'curtain') return;
        log('curtain ' + a.name + '[' + label + '] -> ' + pos + '%');
        runWrites([function() {
          return writeChar(a, ep, HK_TGT_POS, pos);
        }], function() {
          patchEndpoint(a, ep, HK_TGT_POS, pos);
          // HomeKit moves CurrentPosition to TargetPosition; mirror that
          // optimistically so the card reflects the new position at once.
          patchEndpoint(a, ep, HK_CUR_POS, pos);
          logActivity(a.name, pos === 0 ? 'Closed'
            : pos === 100 ? 'Opened' : 'Set to ' + pos + '%');
        });
        return;
      }

      if (op === 'tvs') {
        if (ep.kind !== 'tv') return;
        var inputIdx = Number(parts[3]);
        var inputs = ep.inputs || [];
        var picked = null;
        for (var ii = 0; ii < inputs.length; ii++) {
          if (inputs[ii].svcIndex === inputIdx) picked = inputs[ii];
        }
        if (!picked || !ep.activeIdChar || picked.identifier === null ||
            picked.identifier === undefined) return;
        log('tv input ' + a.name + ' -> ' + picked.name +
            ' (' + picked.identifier + ')');
        runWrites([function() {
          return writeChar(a, ep, HK_ACTIVE_ID, picked.identifier);
        }], function() {
          patchEndpoint(a, ep, HK_ACTIVE_ID, picked.identifier);
          logActivity(a.name, 'Input ' + picked.name);
        });
        return;
      }

      if (op === 'tstep') {
        if (!ep.targetTemperature) return;
        var cur = numValue(ep.targetTemperature);
        if (cur === null) cur = 20;
        var step = parts[3] === 'up' ? 0.5 : -0.5;
        var celsius = Math.round((cur + step) * 10) / 10;
        // (see the legacy tempup/tempdown block below for the alias path)
        log('temperature ' + a.name + ' -> ' + celsius);
        runWrites([function() {
          return writeChar(a, ep, HK_TGT_TEMP, celsius);
        }], function() {
          patchEndpoint(a, ep, HK_TGT_TEMP, celsius);
          logActivity(a.name, celsius.toFixed(1) + '°C');
        });
        return;
      }
      return;
    }

    // --- legacy id-addressed actions (CLI / agent compatible) ---------------

    if (op === 'curtain') {
      // 'curtain_<id>_<pos>' — the accessory id may contain underscores, so
      // split at the LAST underscore (the position suffix).
      var tail = String(actionId).substring('curtain_'.length);
      var splitAt = tail.lastIndexOf('_');
      if (splitAt <= 0) return;
      var curtainId = tail.substring(0, splitAt);
      var curtainPos = Number(tail.substring(splitAt + 1));
      var curtain = findAccessory(curtainId);
      if (!curtain || !curtain.reachable || isNaN(curtainPos)) return;
      var cep = firstEndpoint(curtain, 'curtain');
      if (!cep) return;
      log('curtain write: ' + curtain.name + ' -> ' + curtainPos + '%');
      runWrites([function() {
        return writeChar(curtain, cep, HK_TGT_POS, curtainPos);
      }], function() {
        patchEndpoint(curtain, cep, HK_TGT_POS, curtainPos);
        patchEndpoint(curtain, cep, HK_CUR_POS, curtainPos);
        logActivity(curtain.name, curtainPos === 0 ? 'Closed'
          : curtainPos === 100 ? 'Opened'
          : 'Set to ' + curtainPos + '%');
      });
      return;
    }

    var id = String(actionId).slice(String(actionId).indexOf('_') + 1);
    var acc = findAccessory(id);
    if (!acc || !acc.reachable) return;

    if (op === 'power') {
      var pep = null;
      var allEps = endpointsOf(acc);
      for (var pi = 0; pi < allEps.length; pi++) {
        if (allEps[pi].powerChar) { pep = allEps[pi]; break; }
      }
      if (!pep) return;
      var on = epOn(pep) !== true;
      if (pep.svcIndex >= 0) {
        // multi-service aware: explicit PowerState + service selector
        log('write PowerState: ' + acc.name + ' -> ' + on);
        runWrites([function() {
          return writeChar(acc, pep, pep.powerType, on);
        }], function() {
          patchEndpoint(acc, pep, pep.powerType, on);
          logActivity(acc.name, on ? 'Turned on' : 'Turned off');
        });
      } else {
        // legacy single-service fallback (no service details available)
        log('setPower: ' + acc.name + ' -> ' + on);
        runWrites([function() {
          return home().setPower({ id: acc.id, on: on, name: acc.name,
            room: acc.room });
        }], function() {
          acc.isOn = on;
          logActivity(acc.name, on ? 'Turned on' : 'Turned off');
        });
      }
      return;
    }

    if (op === 'brightup' || op === 'brightdown') {
      var bep = null;
      var bEps = endpointsOf(acc);
      for (var bi = 0; bi < bEps.length; bi++) {
        if (bEps[bi].brightness) { bep = bEps[bi]; break; }
      }
      if (!bep) return;
      var delta = op === 'brightup' ? 10 : -10;
      var bval = Math.min(100, Math.max(0,
        (epBrightness(bep) === null ? 0 : epBrightness(bep)) + delta));
      runWrites([function() {
        return writeChar(acc, bep, HK_BRIGHTNESS, bval);
      }], function() {
        patchEndpoint(acc, bep, HK_BRIGHTNESS, bval);
        logActivity(acc.name, 'Brightness ' + bval + '%');
      });
      return;
    }

    if (op === 'tempup' || op === 'tempdown') {
      var tep = firstEndpoint(acc, 'thermostat');
      if (!tep) return;
      var curT = numValue(tep.targetTemperature);
      if (curT === null) curT = 20;
      var celsius = Math.round(
        (curT + (op === 'tempup' ? 0.5 : -0.5)) * 10) / 10;
      runWrites([function() {
        return writeChar(acc, tep, HK_TGT_TEMP, celsius);
      }], function() {
        patchEndpoint(acc, tep, HK_TGT_TEMP, celsius);
        logActivity(acc.name, celsius.toFixed(1) + '°C');
      });
    }
  }

  function handleDemoEvent(actionId) {
    if (actionId.indexOf('democurtain_') === 0) {
      var tail = actionId.substring('democurtain_'.length);
      var splitAt = tail.lastIndexOf('_');
      var curtainId = tail.substring(0, splitAt);
      var pos = Number(tail.substring(splitAt + 1));
      for (var k = 0; k < devices.length; k++) {
        if (devices[k].id === curtainId) devices[k].position = pos;
      }
      save();
      render();
      return;
    }
    if (actionId === 'temp_up' || actionId === 'temp_down') {
      for (var i = 0; i < devices.length; i++) {
        if (devices[i].type === 'thermostat') {
          devices[i].temp += actionId === 'temp_up' ? 0.5 : -0.5;
          if (devices[i].temp < 10) devices[i].temp = 10;
          if (devices[i].temp > 30) devices[i].temp = 30;
        }
      }
      save();
      render();
      return;
    }
    if (actionId.indexOf('toggle_') === 0) {
      var id = actionId.slice(7);
      for (var j = 0; j < devices.length; j++) {
        var d = devices[j];
        if (d.id !== id) continue;
        if (d.type === 'light') d.on = !d.on;
        if (d.type === 'lock') d.locked = !d.locked;
      }
      save();
      render();
    }
  }

  jsr.onEvent(function(actionId, payload) {
    if (!actionId) return;
    if (actionId === 'retry') {
      checkBridge();
      return;
    }
    if (!loading && !bridgeError && accessories) {
      handleRealEvent(actionId, payload);
    } else {
      handleDemoEvent(actionId);
    }
  });
  jsr.onThemeChange(function(theme) { t = theme; render(); });
  jsr.setTitle('Home');

  jsr.storage.get('devices').then(function(saved) {
    devices = (saved && saved.length) ? saved : clone(DEFAULT_DEVICES);
    render();
    checkBridge();
  });
  jsr.storage.get('activity').then(function(saved) {
    if (saved && saved.length) { activity = saved; render(); }
  });
})();
