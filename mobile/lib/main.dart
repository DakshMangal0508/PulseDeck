import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:battery_plus/battery_plus.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter_ble_peripheral/flutter_ble_peripheral.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/io_client.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:multicast_dns/multicast_dns.dart';
import 'package:webview_flutter/webview_flutter.dart';

const _accent = Color(0xFFB9A2D5);
const _background = Color(0xFF080A0F);
const _surface = Color(0xFF14171F);
const _phoneBleServiceUuid = '81eee26b-a50b-4f4e-a6c1-e036712d2bc8';
const _phoneApiPort = 8002;
const _discoveryChannel = MethodChannel('pulsedeck/discovery');

class PulseDeckHostCandidate {
  const PulseDeckHostCandidate(this.host, this.fingerprint);
  final String host;
  final String fingerprint;
}

String _normalizeFingerprint(String value) =>
    value.replaceAll(':', '').trim().toLowerCase();
bool _validFingerprint(String value) =>
    RegExp(r'^[a-f0-9]{64}$').hasMatch(_normalizeFingerprint(value));

HttpClient _createPinnedHttpClient(String fingerprint) {
  final expected = _normalizeFingerprint(fingerprint);
  // With no system roots, every server certificate must pass the pin callback.
  // HttpClient's badCertificateCallback alone does not inspect system-trusted certificates.
  final client = HttpClient(context: SecurityContext(withTrustedRoots: false));
  client.findProxy = (_) => 'DIRECT';
  client.badCertificateCallback = (certificate, _, __) =>
      _validFingerprint(expected) &&
      sha256.convert(certificate.der).toString() == expected;
  return client;
}

Future<PulseDeckHostCandidate?> discoverPulseDeckHost({
  String? expectedFingerprint,
  bool checkUsb = true,
}) async {
  final fingerprint = expectedFingerprint == null
      ? null
      : _normalizeFingerprint(expectedFingerprint);
  // A paired phone verifies its existing certificate pin over the ADB reverse first.
  const usbHost = 'https://127.0.0.1:$_phoneApiPort';
  if (Platform.isAndroid &&
      checkUsb &&
      fingerprint != null &&
      await _isPulseDeckHost(usbHost, fingerprint)) {
    return PulseDeckHostCandidate(usbHost, fingerprint);
  }
  final discovered = await _discoverPulseDeckMdns(
    expectedFingerprint: fingerprint,
  );
  if (discovered != null) return discovered;
  if (fingerprint != null) return _scanPulseDeckSubnet(fingerprint);
  return null;
}

Future<PulseDeckHostCandidate?> _discoverPulseDeckMdns({
  String? expectedFingerprint,
}) async {
  if (Platform.isIOS) {
    return _discoverPulseDeckBonjourWithNetworkFramework(expectedFingerprint);
  }
  final client = MDnsClient();
  var multicastLockAcquired = false;
  try {
    if (Platform.isAndroid) {
      try {
        await _discoveryChannel.invokeMethod<void>('acquireMulticastLock');
        multicastLockAcquired = true;
      } on Object {
        // Still try DNS-SD if the platform cannot acquire the optional lock.
      }
    }
    await client.start();
    final instances = await client
        .lookup<PtrResourceRecord>(
          ResourceRecordQuery.serverPointer('_pulsedeck._tcp.local.'),
          timeout: const Duration(seconds: 2),
        )
        .take(8)
        .toList();
    // Resolve the small, capped advertisement set concurrently. Serial SRV,
    // TXT, address, and TLS probes let several stale records delay a valid PC.
    final candidates = await Future.wait(
      instances.map(
        (instance) => _resolvePulseDeckMdnsInstance(
          client,
          instance.domainName,
          expectedFingerprint,
        ),
      ),
    );
    for (final candidate in candidates) {
      if (candidate != null) return candidate;
    }
  } catch (_) {
    // Discovery can be blocked by a guest Wi-Fi network. Use the fallback scan.
  } finally {
    client.stop();
    if (multicastLockAcquired) {
      try {
        await _discoveryChannel.invokeMethod<void>('releaseMulticastLock');
      } on Object {
        // The lock is also released when the Android activity is destroyed.
      }
    }
  }
  return null;
}

Future<PulseDeckHostCandidate?> _discoverPulseDeckBonjourWithNetworkFramework(
  String? expectedFingerprint,
) async {
  List<dynamic> records;
  try {
    records =
        await _discoveryChannel
            .invokeListMethod<dynamic>('discover', {
              'expectedFingerprint': expectedFingerprint,
            })
            .timeout(const Duration(seconds: 3)) ??
        const <dynamic>[];
  } on Object {
    return null;
  }
  for (final record in records) {
    if (record is! Map) continue;
    final rawHost = record['host'];
    final port = record['port'];
    if (rawHost is! String || port is! int || port < 1 || port > 65535) {
      continue;
    }
    final host = rawHost.trim().replaceFirst(RegExp(r'\.$'), '');
    final fingerprint = _normalizeFingerprint(
      record['fingerprint'] is String ? record['fingerprint'] as String : '',
    );
    if (host.isEmpty ||
        !_validFingerprint(fingerprint) ||
        (expectedFingerprint != null &&
            fingerprint != _normalizeFingerprint(expectedFingerprint))) {
      continue;
    }
    final address = InternetAddress.tryParse(host);
    final isPrivateAddress = address != null && _isPrivateHostAddress(address);
    if (!isPrivateAddress && !host.toLowerCase().endsWith('.local')) continue;
    try {
      final url = Uri(scheme: 'https', host: host, port: port).toString();
      if (await _isPulseDeckHost(url, fingerprint)) {
        return PulseDeckHostCandidate(url, fingerprint);
      }
    } on Object {
      continue;
    }
  }
  return null;
}

Future<PulseDeckHostCandidate?> _resolvePulseDeckMdnsInstance(
  MDnsClient client,
  String instanceName,
  String? expectedFingerprint,
) async {
  try {
    final services = await client
        .lookup<SrvResourceRecord>(
          ResourceRecordQuery.service(instanceName),
          timeout: const Duration(milliseconds: 700),
        )
        .take(1)
        .toList();
    if (services.isEmpty) return null;
    final service = services.first;
    final textRecords = await client
        .lookup<TxtResourceRecord>(
          ResourceRecordQuery.text(instanceName),
          timeout: const Duration(milliseconds: 700),
        )
        .take(1)
        .toList();
    final properties = textRecords.isEmpty
        ? const <String, String>{}
        : {
            for (final item in textRecords.first.text.split('\u0000'))
              if (item.contains('='))
                item.substring(0, item.indexOf('=')): item.substring(
                  item.indexOf('=') + 1,
                ),
          };
    final fingerprint = _normalizeFingerprint(properties['fingerprint'] ?? '');
    if (!_validFingerprint(fingerprint) ||
        (expectedFingerprint != null && fingerprint != expectedFingerprint)) {
      return null;
    }
    final addresses = await client
        .lookup<IPAddressResourceRecord>(
          ResourceRecordQuery.addressIPv4(service.target),
          timeout: const Duration(milliseconds: 700),
        )
        .take(2)
        .toList();
    for (final record in addresses) {
      if (record.address.type != InternetAddressType.IPv4 ||
          !_isPrivateHostAddress(record.address)) {
        continue;
      }
      final host = 'https://${record.address.address}:${service.port}';
      if (expectedFingerprint == null ||
          await _isPulseDeckHost(host, fingerprint)) {
        return PulseDeckHostCandidate(host, fingerprint);
      }
    }
  } catch (_) {
    // Ignore one stale or malformed advertisement and keep resolving others.
  }
  return null;
}

Future<bool> _isPulseDeckHost(String host, String fingerprint) async {
  final expected = _normalizeFingerprint(fingerprint);
  if (!_validFingerprint(expected)) return false;
  final nativeClient = _createPinnedHttpClient(expected);
  final client = IOClient(nativeClient);
  try {
    final response = await client
        .get(Uri.parse('$host/api/auth/status'))
        .timeout(const Duration(milliseconds: 900));
    if (response.statusCode != 200) return false;
    final body = jsonDecode(response.body);
    return body is Map<String, dynamic> && body['account_configured'] is bool;
  } catch (_) {
    return false;
  } finally {
    client.close();
    nativeClient.close(force: true);
  }
}

Future<PulseDeckHostCandidate?> _scanPulseDeckSubnet(String fingerprint) async {
  final prefixes = <String>{};
  final ownAddresses = <String>{};
  try {
    final interfaces = await NetworkInterface.list(
      includeLoopback: false,
      type: InternetAddressType.IPv4,
    );
    for (final interface in interfaces) {
      for (final address in interface.addresses) {
        final octets = address.rawAddress;
        if (octets.length != 4 || !_isPrivateHostAddress(address)) continue;
        final parts = address.address.split('.');
        prefixes.add(parts.take(3).join('.'));
        ownAddresses.add(address.address);
      }
    }
  } on SocketException {
    return null;
  }

  final candidates = <String>[];
  if (prefixes.contains('10.0.2')) candidates.add('10.0.2.2');
  for (final prefix in prefixes) {
    final ownLastOctets = ownAddresses
        .where((address) => address.startsWith('$prefix.'))
        .map((address) => int.tryParse(address.split('.').last) ?? 128)
        .toList();
    final center = ownLastOctets.isEmpty ? 128 : ownLastOctets.first;
    final octets = List<int>.generate(254, (index) => index + 1)
      ..removeWhere((octet) => ownLastOctets.contains(octet))
      ..sort((a, b) => (a - center).abs().compareTo((b - center).abs()));
    candidates.addAll(octets.map((octet) => '$prefix.$octet'));
  }

  for (var offset = 0; offset < candidates.length; offset += 48) {
    final end = (offset + 48).clamp(0, candidates.length);
    final results = await Future.wait(
      candidates.sublist(offset, end).map((address) async {
        final host = 'https://$address:$_phoneApiPort';
        return await _isPulseDeckHost(host, fingerprint) ? host : null;
      }),
    );
    final hosts = results.whereType<String>();
    if (hosts.isNotEmpty)
      return PulseDeckHostCandidate(hosts.first, fingerprint);
  }
  return null;
}

bool _isPrivateHostAddress(InternetAddress address) {
  final bytes = address.rawAddress;
  return bytes.length == 4 &&
      (bytes[0] == 10 ||
          (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) ||
          (bytes[0] == 192 && bytes[1] == 168) ||
          (bytes[0] == 169 && bytes[1] == 254) ||
          bytes[0] == 127);
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await SystemChrome.setPreferredOrientations(const [
    DeviceOrientation.landscapeLeft,
    DeviceOrientation.landscapeRight,
  ]);
  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  runApp(const PulseDeckApp());
}

class PulseDeckApp extends StatefulWidget {
  const PulseDeckApp({super.key});

  @override
  State<PulseDeckApp> createState() => _PulseDeckAppState();
}

class _PulseDeckAppState extends State<PulseDeckApp> {
  final _store = const FlutterSecureStorage();
  MobileSession? _session;
  String? _trustedHost;
  String? _trustedFingerprint;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _restoreSession();
  }

  Future<void> _restoreSession() async {
    final host = await _store.read(key: 'host');
    final fingerprint = await _store.read(key: 'certificate_fingerprint');
    final token = await _store.read(key: 'token');
    final username = await _store.read(key: 'username');
    final deviceId = await _store.read(key: 'device_id');
    final deviceName = await _store.read(key: 'device_name');
    final wifiFallbackHost = await _store.read(key: 'wifi_fallback_host');
    final trustedHost =
        host?.startsWith('https://127.0.0.1:') == true &&
            wifiFallbackHost?.isNotEmpty == true
        ? wifiFallbackHost
        : host;
    if (!mounted) return;
    setState(() {
      _trustedHost = trustedHost;
      _trustedFingerprint = fingerprint;
      _session =
          host != null &&
              token != null &&
              username != null &&
              fingerprint != null
          ? MobileSession(
              host: host,
              certificateFingerprint: fingerprint,
              token: token,
              username: username,
              deviceId: deviceId,
              deviceName: deviceName ?? 'PulseDeck phone',
              wifiFallbackHost: wifiFallbackHost?.isNotEmpty == true
                  ? wifiFallbackHost
                  : null,
            )
          : null;
      _loading = false;
    });
  }

  Future<void> _signIn(
    String host,
    String fingerprint,
    String username,
    String password,
  ) async {
    final api = PulseDeckApi(host, certificateFingerprint: fingerprint);
    late final Map<String, dynamic> result;
    try {
      result = await api.login(username, password);
    } finally {
      api.close();
    }
    final session = MobileSession(
      host: host,
      certificateFingerprint: fingerprint,
      token: result['token'] as String,
      username: result['username'] as String,
      deviceId: result['device_id'] as String?,
      deviceName: result['device_name'] as String? ?? 'PulseDeck phone',
    );
    await _saveSession(session);
  }

  Future<void> _pair(
    String host,
    String fingerprint,
    Map<String, dynamic> result,
  ) async {
    final session = MobileSession(
      host: host,
      certificateFingerprint: fingerprint,
      token: result['token'] as String,
      username: result['username'] as String,
      deviceId: result['device_id'] as String?,
      deviceName: result['device_name'] as String? ?? 'PulseDeck phone',
    );
    await _saveSession(session);
  }

  Future<void> _saveSession(MobileSession? session) async {
    if (session == null) {
      await _signOut();
      return;
    }
    await _store.write(key: 'host', value: session.host);
    await _store.write(
      key: 'certificate_fingerprint',
      value: session.certificateFingerprint,
    );
    await _store.write(key: 'token', value: session.token);
    await _store.write(key: 'username', value: session.username);
    await _store.write(key: 'device_id', value: session.deviceId ?? '');
    await _store.write(
      key: 'wifi_fallback_host',
      value: session.wifiFallbackHost ?? '',
    );
    await _store.write(
      key: 'device_name',
      value: session.deviceName ?? 'PulseDeck phone',
    );
    if (mounted) {
      setState(() {
        _session = session;
        _trustedHost = session.host.startsWith('https://127.0.0.1:')
            ? session.wifiFallbackHost ?? session.host
            : session.host;
        _trustedFingerprint = session.certificateFingerprint;
      });
    }
  }

  Future<void> _signOut() async {
    final session = _session;
    if (session != null) {
      final api = PulseDeckApi(
        session.host,
        certificateFingerprint: session.certificateFingerprint,
      );
      try {
        await api.logout(session.token);
      } catch (_) {
        // Clear local credentials even when the PC is offline.
      } finally {
        api.close();
      }
    }
    // Keep the pinned endpoint (never the account token) so the sign-in page
    // can retry this PC directly when local mDNS discovery is blocked.
    final rememberedHost = session == null
        ? _trustedHost
        : session.host.startsWith('https://127.0.0.1:')
        ? session.wifiFallbackHost ?? session.host
        : session.host;
    final rememberedFingerprint =
        session?.certificateFingerprint ?? _trustedFingerprint;
    if (rememberedHost != null && rememberedFingerprint != null) {
      await _store.write(key: 'host', value: rememberedHost);
      await _store.write(
        key: 'certificate_fingerprint',
        value: rememberedFingerprint,
      );
    }
    await _store.delete(key: 'token');
    await _store.delete(key: 'username');
    await _store.delete(key: 'device_id');
    await _store.delete(key: 'device_name');
    if (mounted) {
      setState(() {
        _session = null;
        _trustedHost = rememberedHost;
        _trustedFingerprint = rememberedFingerprint;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'PulseDeck',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        brightness: Brightness.dark,
        scaffoldBackgroundColor: _background,
        colorScheme: ColorScheme.fromSeed(
          seedColor: _accent,
          brightness: Brightness.dark,
          surface: _surface,
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: const Color(0xFF121314),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0x25FFFFFF)),
          ),
        ),
        useMaterial3: true,
      ),
      home: _loading
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : _session == null
          ? SignInPage(
              onSignIn: _signIn,
              onPair: _pair,
              trustedHost: _trustedHost,
              trustedFingerprint: _trustedFingerprint,
            )
          : WebDashboard(session: _session!, onSessionChanged: _saveSession),
    );
  }
}

class MobileSession {
  const MobileSession({
    required this.host,
    required this.certificateFingerprint,
    required this.token,
    required this.username,
    this.deviceId,
    this.deviceName,
    this.wifiFallbackHost,
  });

  final String host;
  final String certificateFingerprint;
  final String token;
  final String username;
  final String? deviceId;
  final String? deviceName;
  final String? wifiFallbackHost;

  MobileSession copyWith({String? host, String? wifiFallbackHost}) =>
      MobileSession(
        host: host ?? this.host,
        certificateFingerprint: certificateFingerprint,
        token: token,
        username: username,
        deviceId: deviceId,
        deviceName: deviceName,
        wifiFallbackHost: wifiFallbackHost ?? this.wifiFallbackHost,
      );
}

class PulseDeckApi {
  PulseDeckApi(String host, {required String certificateFingerprint})
    : baseUri = Uri.parse(host),
      _certificateFingerprint = _normalizeFingerprint(certificateFingerprint),
      _httpClient = _createPinnedHttpClient(certificateFingerprint) {
    if (baseUri.scheme != 'https' ||
        !baseUri.hasAuthority ||
        baseUri.host.isEmpty) {
      throw ArgumentError.value(
        host,
        'host',
        'PulseDeck phone API requires an HTTPS host',
      );
    }
    if (!_validFingerprint(_certificateFingerprint)) {
      throw ArgumentError.value(
        certificateFingerprint,
        'certificateFingerprint',
        'Expected a SHA-256 certificate fingerprint',
      );
    }
  }

  final Uri baseUri;
  final String _certificateFingerprint;
  final HttpClient _httpClient;
  Future<Map<String, dynamic>> login(
    String username,
    String password, {
    String deviceName = 'PulseDeck phone',
  }) async {
    return _request(
      'POST',
      '/api/auth/login',
      body: {
        'username': username,
        'password': password,
        'device_name': deviceName,
      },
    );
  }

  Future<Map<String, dynamic>> accountStatus() =>
      _request('GET', '/api/auth/status');

  Future<Map<String, dynamic>> pair(
    String code, {
    String deviceName = 'PulseDeck phone',
  }) => _request(
    'POST',
    '/api/auth/pair',
    body: {'code': code, 'device_name': deviceName},
  );

  Future<Map<String, dynamic>> status(String token) =>
      _request('GET', '/api/status', token: token);

  Future<void> media(String token, String action) async {
    await _request(
      'POST',
      '/api/media',
      token: token,
      body: {'action': action},
    );
  }

  Future<void> volume(String token, double level) async {
    await _request(
      'POST',
      '/api/volume',
      token: token,
      body: {'target': 'master', 'level': level},
    );
  }

  Future<void> logout(String token) async {
    await _request('POST', '/api/auth/logout', token: token);
  }

  Future<void> reportPresence(
    String token,
    Map<String, Object?> details,
  ) async {
    await _request('POST', '/api/phones/presence', token: token, body: details);
  }

  Future<Map<String, dynamic>> _request(
    String method,
    String path, {
    String? token,
    Map<String, Object?>? body,
  }) async {
    final uri = baseUri.resolve(path);
    final headers = <String, String>{
      'Content-Type': 'application/json',
      'X-API-Token': token ?? '',
    };
    late HttpClientResponse response;
    try {
      final request = await _httpClient
          .openUrl(method, uri)
          .timeout(const Duration(seconds: 8));
      request.followRedirects = false;
      headers.forEach(request.headers.set);
      if (body != null) request.write(jsonEncode(body));
      response = await request.close().timeout(const Duration(seconds: 8));
    } on HandshakeException {
      throw const ApiException(
        'PulseDeck could not establish a verified TLS connection. Check that the PC is running and confirm its SHA-256 fingerprint.',
      );
    } on TimeoutException {
      throw const ApiException(
        'The PC did not respond. Check the address and Wi-Fi.',
      );
    } on IOException {
      throw const ApiException(
        'Could not reach the PC. Check the address and Wi-Fi.',
      );
    }

    Map<String, dynamic> decoded;
    try {
      final responseBody = await utf8.decoder
          .bind(response)
          .join()
          .timeout(const Duration(seconds: 8));
      final payload = responseBody.isEmpty
          ? <String, dynamic>{}
          : jsonDecode(responseBody);
      if (payload is! Map<String, dynamic>) {
        throw const FormatException('Expected a JSON object');
      }
      decoded = payload;
    } on TimeoutException {
      throw const ApiException(
        'The PC did not respond. Check the address and Wi-Fi.',
      );
    } on FormatException {
      throw const ApiException('The PC returned an unreadable response.');
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
        decoded['detail'] as String? ??
            'PulseDeck returned ${response.statusCode}.',
        statusCode: response.statusCode,
      );
    }
    return decoded;
  }

  void close() {
    _httpClient.close(force: true);
  }
}

class ApiException implements Exception {
  const ApiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

class SignInPage extends StatefulWidget {
  const SignInPage({
    required this.onSignIn,
    required this.onPair,
    this.trustedHost,
    this.trustedFingerprint,
    super.key,
  });
  final Future<void> Function(
    String host,
    String fingerprint,
    String username,
    String password,
  )
  onSignIn;
  final Future<void> Function(
    String host,
    String fingerprint,
    Map<String, dynamic> result,
  )
  onPair;
  final String? trustedHost;
  final String? trustedFingerprint;

  @override
  State<SignInPage> createState() => _SignInPageState();
}

class _SignInPageState extends State<SignInPage> {
  final _formKey = GlobalKey<FormState>();
  final _fingerprint = TextEditingController();
  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  bool _discovering = true;
  bool _pinConfirmed = false;
  bool _discoveryInProgress = false;
  bool? _accountConfigured;
  Timer? _retryDiscoveryTimer;
  String? _detectedHost;
  String _networkHint = 'Checking the phone network…';
  String _discoveryMessage = 'Searching for PulseDeck host…';
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _discoverHost());
  }

  @override
  void dispose() {
    _retryDiscoveryTimer?.cancel();
    _fingerprint.dispose();
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _scanPairingCode() async {
    final scanned = await Navigator.of(context).push<String>(
      MaterialPageRoute(builder: (_) => const PairingQrScannerPage()),
    );
    if (scanned == null || !mounted) return;
    final link = Uri.tryParse(scanned.trim());
    final fragment = link?.fragment ?? '';
    final pairing = Uri.splitQueryString(fragment);
    final code = pairing['pair'];
    final fingerprint = _normalizeFingerprint(pairing['fingerprint'] ?? '');
    if (code == null || code.length < 32 || !_validFingerprint(fingerprint)) {
      setState(() => _error = 'That QR code is not a PulseDeck pairing code.');
      return;
    }
    if (link != null && link.hasAuthority && link.scheme != 'https') {
      setState(() => _error = 'PulseDeck pairing links must use HTTPS.');
      return;
    }
    var host = link != null && link.hasAuthority
        ? Uri(
            scheme: link.scheme,
            host: link.host,
            port: link.hasPort ? link.port : null,
          ).toString()
        : _detectedHost;
    host ??= (await discoverPulseDeckHost(
      expectedFingerprint: fingerprint,
    ))?.host;
    if (!mounted) return;
    if (host == null) {
      setState(
        () => _error =
            'Could not find the PulseDeck PC. Connect by Wi-Fi or USB and retry.',
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    String? failure;
    final candidateHosts = <String>[host];
    try {
      final currentHost = await discoverPulseDeckHost(
        expectedFingerprint: fingerprint,
      );
      if (currentHost != null && !candidateHosts.contains(currentHost.host)) {
        candidateHosts.add(currentHost.host);
      }
    } catch (_) {
      // The address embedded in the QR may still be reachable.
    }
    if (!mounted) return;
    for (final candidate in candidateHosts) {
      final api = PulseDeckApi(candidate, certificateFingerprint: fingerprint);
      try {
        final result = await api.pair(code);
        await widget.onPair(candidate, fingerprint, result);
        return;
      } on ApiException catch (error) {
        failure = error.message;
      } catch (_) {
        failure =
            'Could not pair this phone. Refresh the QR code on the PC and try again.';
      } finally {
        api.close();
      }
    }
    if (mounted) {
      setState(() {
        _error =
            failure ??
            'Could not pair this phone. Refresh the QR code on the PC and try again.';
        _busy = false;
      });
    }
  }

  Future<String?> _discoverHost() async {
    if (_discoveryInProgress) return _detectedHost;
    _discoveryInProgress = true;
    _retryDiscoveryTimer?.cancel();
    await _refreshPhoneNetworkHint();
    if (mounted) {
      setState(() {
        _discovering = true;
        _discoveryMessage = 'Searching for PulseDeck host…';
      });
    }

    String? foundHost;
    try {
      final rememberedHost = widget.trustedHost?.trim() ?? '';
      final rememberedFingerprint = _normalizeFingerprint(
        widget.trustedFingerprint ?? '',
      );
      final rememberedUri = Uri.tryParse(rememberedHost);
      final rememberedEndpointIsValid =
          rememberedUri != null &&
          rememberedUri.scheme == 'https' &&
          rememberedUri.userInfo.isEmpty &&
          rememberedUri.hasAuthority &&
          rememberedUri.port == _phoneApiPort &&
          _validFingerprint(rememberedFingerprint);
      if (rememberedEndpointIsValid) {
        final statusClient = PulseDeckApi(
          rememberedHost,
          certificateFingerprint: rememberedFingerprint,
        );
        try {
          final body = await statusClient.accountStatus().timeout(
            const Duration(seconds: 3),
          );
          foundHost = rememberedHost;
          if (mounted) {
            setState(() {
              _detectedHost = rememberedHost;
              _fingerprint.text = rememberedFingerprint;
              _accountConfigured = body['account_configured'] == true;
              _discoveryMessage = Uri.parse(rememberedHost).host == '127.0.0.1'
                  ? 'PC connected Â· USB'
                  : 'PC connected Â· Wi-Fi';
              _pinConfirmed = true;
            });
          }
          return foundHost;
        } catch (_) {
          // The PC may have moved networks. Continue through local discovery.
        } finally {
          statusClient.close();
        }
      }
      final candidate = await discoverPulseDeckHost();
      if (candidate != null) {
        foundHost = candidate.host;
        var configured = false;
        final statusClient = PulseDeckApi(
          foundHost,
          certificateFingerprint: candidate.fingerprint,
        );
        try {
          final body = await statusClient.accountStatus();
          configured = body['account_configured'] == true;
        } catch (_) {
          foundHost = null;
        } finally {
          statusClient.close();
        }
        if (foundHost != null && mounted) {
          setState(() {
            _detectedHost = foundHost;
            _fingerprint.text = candidate.fingerprint;
            _accountConfigured = configured;
            _discoveryMessage = Uri.parse(foundHost!).host == '127.0.0.1'
                ? 'Host connected · USB'
                : 'Host connected · Wi-Fi';
            _pinConfirmed = false;
          });
        }
      }
    } catch (_) {
      // Keep the sign-in page available if a network interface changes mid-query.
    } finally {
      _discoveryInProgress = false;
      if (mounted) {
        setState(() {
          _discovering = false;
          if (foundHost == null) {
            _accountConfigured = null;
            _detectedHost = null;
            _fingerprint.clear();
            _pinConfirmed = false;
            _discoveryMessage = 'PC not found Â· scan the Windows QR code';
          }
        });
        if (foundHost == null) {
          _retryDiscoveryTimer = Timer(
            const Duration(seconds: 8),
            () => _discoverHost(),
          );
        }
      }
    }
    return foundHost;
  }

  Future<void> _refreshPhoneNetworkHint() async {
    try {
      final transports = await Connectivity().checkConnectivity();
      final hasWifi = transports.contains(ConnectivityResult.wifi);
      final hasEthernet = transports.contains(ConnectivityResult.ethernet);
      final hasMobile = transports.contains(ConnectivityResult.mobile);
      final hint = hasWifi || hasEthernet
          ? 'Phone is on the local network. A wired PC connection works when both devices can reach each other.'
          : hasMobile
          ? 'Phone is on mobile data. Join the same Wi-Fi/LAN as the PC; a private PC address cannot be reached over LTE.'
          : 'Connect the phone to Wi-Fi or USB so it can reach the PC.';
      if (mounted) setState(() => _networkHint = hint);
    } on Object {
      if (mounted) {
        setState(
          () => _networkHint =
              'Connect the phone and PC to the same local network.',
        );
      }
    }
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final host = _detectedHost;
    if (host == null) {
      setState(
        () => _error =
            'PulseDeck is offline. Retry discovery or scan the PC QR code.',
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final fingerprint = _normalizeFingerprint(_fingerprint.text);
      if (!_pinConfirmed) {
        throw const ApiException(
          'Compare the certificate fingerprint with PulseDeck on your PC, then confirm below.',
        );
      }
      if (!_validFingerprint(fingerprint)) {
        throw const ApiException(
          'PulseDeck did not provide a valid security fingerprint. Retry discovery or scan the PC QR code.',
        );
      }
      final api = PulseDeckApi(host, certificateFingerprint: fingerprint);
      late final Map<String, dynamic> accountStatus;
      try {
        accountStatus = await api.accountStatus();
      } finally {
        api.close();
      }
      final accountExists = accountStatus['account_configured'] == true;
      if (mounted) {
        setState(() {
          _accountConfigured = accountExists;
          _detectedHost = host;
          _discoveryMessage = accountExists
              ? 'Host connected · account found'
              : 'Host connected · no account found';
        });
      }
      if (!accountExists) {
        throw const ApiException(
          'No account is set up on this PC. Create your PulseDeck account on the Windows app first.',
        );
      }
      await widget.onSignIn(
        host,
        fingerprint,
        _username.text.trim(),
        _password.text,
      );
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Sign in failed. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: _background,
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  Color(0xFF17141B),
                  Color(0xFF111218),
                  Color(0xFF0C0D12),
                ],
                stops: [0, 0.42, 1],
              ),
            ),
          ),
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: RadialGradient(
                center: Alignment(-0.9, -0.8),
                radius: 1.15,
                colors: [Color(0x287F659B), Color(0x000C0D12)],
                stops: [0, 1],
              ),
            ),
          ),
          const Positioned.fill(
            child: CustomPaint(painter: _SignInGridPainter()),
          ),
          SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.symmetric(
                  horizontal: 20,
                  vertical: 16,
                ),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 960),
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final narrow = constraints.maxWidth < 680;
                      return Container(
                        decoration: BoxDecoration(
                          color: const Color(0xF014151B),
                          borderRadius: BorderRadius.circular(22),
                          border: Border.all(color: const Color(0xFF39333F)),
                          boxShadow: const [
                            BoxShadow(
                              color: Color(0x33000000),
                              blurRadius: 38,
                              offset: Offset(0, 18),
                            ),
                          ],
                        ),
                        child: narrow
                            ? Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  _buildSignInIntro(),
                                  const Divider(
                                    height: 1,
                                    color: Color(0xFF2C2931),
                                  ),
                                  _buildAccessPanel(),
                                ],
                              )
                            : IntrinsicHeight(
                                child: Row(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    Expanded(
                                      flex: 5,
                                      child: _buildSignInIntro(),
                                    ),
                                    const VerticalDivider(
                                      width: 1,
                                      color: Color(0xFF2C2931),
                                    ),
                                    Expanded(
                                      flex: 6,
                                      child: _buildAccessPanel(),
                                    ),
                                  ],
                                ),
                              ),
                      );
                    },
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSignInIntro() => Padding(
    padding: const EdgeInsets.fromLTRB(24, 22, 24, 20),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                color: const Color(0xFFB9A2D5),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFFD5C6E7)),
              ),
              child: const Icon(
                Icons.graphic_eq_rounded,
                color: Color(0xFF17141B),
                size: 23,
              ),
            ),
            const SizedBox(width: 11),
            const Text.rich(
              TextSpan(
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 2.2,
                  color: Color(0xFFF1EDF5),
                ),
                children: [
                  TextSpan(text: 'PULSE'),
                  TextSpan(
                    text: 'DECK',
                    style: TextStyle(color: Color(0xFFB9A2D5)),
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 27),
        const Text(
          'Your PC,\nwithin reach.',
          style: TextStyle(
            fontSize: 27,
            height: 1.08,
            fontWeight: FontWeight.w600,
            letterSpacing: -0.7,
            color: Color(0xFFF2EFF4),
          ),
        ),
        const SizedBox(height: 11),
        const Text(
          'Connect to your PulseDeck deck over your local network. The PC can use Ethernet while your phone stays on Wi-Fi.',
          style: TextStyle(
            fontSize: 11,
            height: 1.65,
            color: Color(0xFFAAA4B0),
          ),
        ),
        const SizedBox(height: 21),
        OutlinedButton.icon(
          onPressed: _busy ? null : _scanPairingCode,
          icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
          label: const Text('Scan pairing code'),
          style: OutlinedButton.styleFrom(
            foregroundColor: const Color(0xFFECE5F4),
            backgroundColor: const Color(0x1FB9A2D5),
            side: const BorderSide(color: Color(0xFF665675)),
            minimumSize: const Size.fromHeight(42),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(11),
            ),
            textStyle: const TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
        const SizedBox(height: 7),
        const Text(
          'Use the QR code in the Windows editor.',
          style: TextStyle(fontSize: 9, color: Color(0xFF817A89)),
        ),
        const SizedBox(height: 17),
        _buildHostStatus(),
      ],
    ),
  );

  Widget _buildAccessPanel() => Padding(
    padding: const EdgeInsets.fromLTRB(24, 25, 24, 22),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text(
          'ACCOUNT',
          style: TextStyle(
            fontSize: 9,
            letterSpacing: 1.6,
            fontWeight: FontWeight.w700,
            color: Color(0xFFA99AB8),
          ),
        ),
        const SizedBox(height: 7),
        const Text(
          'Sign in',
          style: TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.w600,
            letterSpacing: -0.3,
            color: Color(0xFFF0EDF3),
          ),
        ),
        const SizedBox(height: 4),
        const Text(
          'Use the account saved on your PulseDeck PC.',
          style: TextStyle(fontSize: 10, color: Color(0xFF96909D)),
        ),
        const SizedBox(height: 17),
        if (_accountConfigured == true)
          _buildSignInForm()
        else if (_accountConfigured == false)
          _buildAccountSetupNotice()
        else
          _buildOfflineNotice(),
        if (_error != null) ...[
          const SizedBox(height: 12),
          _buildErrorMessage(_error!),
        ],
      ],
    ),
  );

  Widget _buildSignInForm() {
    return Form(
      key: _formKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _buildFieldLabel('Username'),
          const SizedBox(height: 6),
          TextFormField(
            controller: _username,
            autocorrect: false,
            textCapitalization: TextCapitalization.none,
            textInputAction: TextInputAction.next,
            style: const TextStyle(fontSize: 12, color: Color(0xFFE4E4E7)),
            decoration: _webInputDecoration(),
            validator: (value) => value == null || value.trim().isEmpty
                ? 'Enter your username'
                : null,
          ),
          const SizedBox(height: 16),
          _buildFieldLabel('Password'),
          const SizedBox(height: 6),
          TextFormField(
            controller: _password,
            obscureText: true,
            onFieldSubmitted: (_) => _submit(),
            style: const TextStyle(fontSize: 12, color: Color(0xFFE4E4E7)),
            decoration: _webInputDecoration(),
            validator: (value) =>
                value == null || value.isEmpty ? 'Enter your password' : null,
          ),
          if (_accountConfigured == true) ...[
            const SizedBox(height: 2),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: _showPasswordResetInfo,
                style: TextButton.styleFrom(
                  foregroundColor: const Color(0xFFD5C6E7),
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  minimumSize: const Size(0, 36),
                  textStyle: const TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                child: const Text('Forgot password?'),
              ),
            ),
          ],
          if (_detectedHost != null) ...[
            const SizedBox(height: 10),
            _buildSecurityConfirmation(),
          ],
          const SizedBox(height: 10),
          _buildSignInButton(),
        ],
      ),
    );
  }

  Widget _buildFieldLabel(String label) => Padding(
    padding: const EdgeInsets.only(left: 1),
    child: Text(
      label,
      style: const TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w500,
        color: Color(0xFFD4D4D8),
      ),
    ),
  );

  Widget _buildSecurityConfirmation() {
    final fingerprint = _normalizeFingerprint(_fingerprint.text);
    final displayFingerprint = fingerprint.length == 64
        ? '${fingerprint.substring(0, 32)}\n${fingerprint.substring(32)}'
        : 'Waiting for the PC security fingerprint';
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
      decoration: BoxDecoration(
        color: const Color(0xFF201C27),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: const Color(0xFF40354E)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'PC certificate',
            style: TextStyle(
              fontSize: 10,
              color: Color(0xFFBDB1CD),
              letterSpacing: 0.4,
            ),
          ),
          const SizedBox(height: 5),
          Text(
            displayFingerprint,
            style: const TextStyle(
              fontSize: 9,
              height: 1.45,
              letterSpacing: 0.15,
              color: Color(0xFFD9D0E4),
              fontFamily: 'monospace',
            ),
          ),
          CheckboxListTile(
            value: _pinConfirmed,
            onChanged: (value) =>
                setState(() => _pinConfirmed = value ?? false),
            dense: true,
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            title: const Text(
              'I checked this on my PC',
              style: TextStyle(fontSize: 10, color: Color(0xFFBDB7C6)),
            ),
          ),
        ],
      ),
    );
  }

  InputDecoration _webInputDecoration({String? hintText}) => InputDecoration(
    hintText: hintText,
    hintStyle: const TextStyle(color: Color(0xFF52525B), fontSize: 12),
    filled: true,
    fillColor: const Color(0xC0030509),
    isDense: true,
    contentPadding: const EdgeInsets.symmetric(horizontal: 11, vertical: 12),
    enabledBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(10),
      borderSide: const BorderSide(color: Color(0x14FFFFFF)),
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(10),
      borderSide: const BorderSide(color: Color(0xFFB9A2D5)),
    ),
    errorBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(10),
      borderSide: const BorderSide(color: Color(0xCCF87171)),
    ),
    focusedErrorBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(10),
      borderSide: const BorderSide(color: Color(0xCCF87171)),
    ),
  );

  Widget _buildSignInButton() => SizedBox(
    height: 44,
    child: Material(
      color: Colors.transparent,
      child: Ink(
        decoration: BoxDecoration(
          color: const Color(0xFFB9A2D5),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: const Color(0xFFD8CBE7)),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: _busy || _accountConfigured == false ? null : _submit,
          child: Center(
            child: _busy
                ? const SizedBox.square(
                    dimension: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Color(0xFF17141B),
                    ),
                  )
                : const Text(
                    'Sign in',
                    style: TextStyle(
                      color: Color(0xFF17141B),
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
          ),
        ),
      ),
    ),
  );

  Widget _buildAccountSetupNotice() => DecoratedBox(
    decoration: const BoxDecoration(
      border: Border.fromBorderSide(BorderSide(color: Color(0x14FFFFFF))),
      borderRadius: BorderRadius.all(Radius.circular(12)),
      color: Color(0x08FFFFFF),
    ),
    child: const Padding(
      padding: EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'No account was found on this PC.',
            style: TextStyle(fontSize: 13, color: Color(0xFFE4E4E7)),
          ),
          SizedBox(height: 8),
          Text(
            'Create your PulseDeck account in the Windows app first, then scan its pairing code here.',
            style: TextStyle(
              fontSize: 11,
              height: 1.6,
              color: Color(0xFF85858E),
            ),
          ),
          SizedBox(height: 8),
        ],
      ),
    ),
  );

  Widget _buildOfflineNotice() => Container(
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      border: Border.all(color: const Color(0x14FFFFFF)),
      borderRadius: BorderRadius.circular(12),
      color: const Color(0x08FFFFFF),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Waiting for your PulseDeck PC.',
          style: TextStyle(fontSize: 13, height: 1.5, color: Color(0xFFE4E4E7)),
        ),
        SizedBox(height: 8),
        Text(
          _networkHint,
          style: const TextStyle(
            fontSize: 11,
            height: 1.6,
            color: Color(0xFFD0C3DD),
          ),
        ),
        const SizedBox(height: 7),
        const Text(
          'Keep this app open while it searches. If it stays offline, scan the single QR code in the Windows editor.',
          style: TextStyle(fontSize: 10, height: 1.5, color: Color(0xFF85858E)),
        ),
      ],
    ),
  );

  Widget _buildErrorMessage(String message) => Container(
    width: double.infinity,
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      border: Border.all(color: const Color(0x33F87171)),
      borderRadius: BorderRadius.circular(9),
      color: const Color(0x10F87171),
    ),
    child: Text(
      message,
      style: const TextStyle(
        fontSize: 11,
        height: 1.45,
        color: Color(0xFFFECACA),
      ),
    ),
  );

  Widget _buildHostStatus() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const Divider(height: 1, color: Color(0x12FFFFFF)),
      const SizedBox(height: 14),
      Row(
        children: [
          if (_discovering)
            const SizedBox.square(
              dimension: 13,
              child: CircularProgressIndicator(
                strokeWidth: 1.7,
                color: Color(0xFFB0B0B5),
              ),
            )
          else
            Icon(
              _detectedHost != null ? Icons.check_circle : Icons.close,
              size: 14,
              color: _detectedHost != null
                  ? const Color(0xFF79D6A4)
                  : const Color(0xFFB9A2D5),
            ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              _discoveryMessage,
              style: const TextStyle(
                fontFamily: 'monospace',
                fontSize: 10,
                letterSpacing: 0.25,
                color: Color(0xFFB0B0B5),
              ),
            ),
          ),
          if (!_discovering)
            TextButton(
              onPressed: _discoverHost,
              style: TextButton.styleFrom(
                foregroundColor: const Color(0xFFD5C6E7),
                minimumSize: const Size(0, 32),
                padding: const EdgeInsets.symmetric(horizontal: 6),
                textStyle: const TextStyle(
                  fontSize: 10,
                  fontWeight: FontWeight.w600,
                ),
              ),
              child: const Text('Retry'),
            ),
        ],
      ),
    ],
  );

  Future<void> _showPasswordResetInfo() async {
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Reset password'),
        content: const Text(
          'Open PulseDeck on your PC to reset your local account password.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Got it'),
          ),
        ],
      ),
    );
  }
}

class PairingQrScannerPage extends StatefulWidget {
  const PairingQrScannerPage({super.key});

  @override
  State<PairingQrScannerPage> createState() => _PairingQrScannerPageState();
}

class _SignInGridPainter extends CustomPainter {
  const _SignInGridPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final dots = Paint()..color = const Color(0x1BB9A2D5);
    for (double y = 15; y < size.height; y += 28) {
      for (double x = 15; x < size.width; x += 28) {
        canvas.drawCircle(Offset(x, y), 0.75, dots);
      }
    }
    final seam = Paint()
      ..color = const Color(0x148F7BA6)
      ..strokeWidth = 1;
    canvas.drawLine(
      Offset(size.width * 0.08, size.height * 0.92),
      Offset(size.width * 0.34, size.height * 0.08),
      seam,
    );
  }

  @override
  bool shouldRepaint(covariant _SignInGridPainter oldDelegate) => false;
}

class _PairingQrScannerPageState extends State<PairingQrScannerPage> {
  bool _handled = false;

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    for (final barcode in capture.barcodes) {
      final value = barcode.rawValue;
      if (value == null || value.isEmpty) continue;
      _handled = true;
      Navigator.of(context).pop(value);
      return;
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: _background,
    appBar: AppBar(
      backgroundColor: _background,
      title: const Text('Scan PulseDeck QR'),
    ),
    body: Column(
      children: [
        const Padding(
          padding: EdgeInsets.fromLTRB(24, 10, 24, 22),
          child: Text(
            'On your PC, open Connection → QR and point your camera at the code.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.white70),
          ),
        ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(24),
              child: MobileScanner(onDetect: _onDetect),
            ),
          ),
        ),
      ],
    ),
  );
}

class WebDashboard extends StatefulWidget {
  const WebDashboard({
    required this.session,
    required this.onSessionChanged,
    super.key,
  });

  final MobileSession session;
  final Future<void> Function(MobileSession? session) onSessionChanged;

  @override
  State<WebDashboard> createState() => _WebDashboardState();
}

class _WebDashboardState extends State<WebDashboard>
    with WidgetsBindingObserver {
  static const _webOrigin = 'http://127.0.0.1:5173';
  late final WebViewController _controller;
  late HttpClient _phoneApiClient;
  final _battery = Battery();
  final _connectivity = Connectivity();
  final _peripheral = FlutterBlePeripheral();
  final _presenceStatus = ValueNotifier<String>(
    'Waiting for phone details to sync',
  );
  final _dashboardStatus = ValueNotifier<String>(
    'Checking the dashboard connection',
  );
  final _usbRouteStatus = ValueNotifier<String>(
    'USB route has not been checked',
  );
  final _layoutSyncStatus = ValueNotifier<String>(
    'Waiting for phone layouts from the PC',
  );
  HttpServer? _server;
  late final String _localApiProxyKey = base64Url.encode(
    List<int>.generate(32, (_) => math.Random.secure().nextInt(256)),
  );
  Timer? _presenceTimer;
  Timer? _routeMonitorTimer;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySubscription;
  StreamSubscription<Uint8List>? _bleWriteSubscription;
  String? _error;
  String _bluetoothMessage = 'Bluetooth link is off';
  bool _bluetoothAdvertising = false;
  bool _reconnecting = false;
  bool _reconnectPending = false;
  bool _presenceSyncing = false;
  bool _sessionBootstrapped = false;
  bool _isForeground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _isForeground =
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
    _phoneApiClient = _createPinnedHttpClient(
      widget.session.certificateFingerprint,
    )..connectionTimeout = const Duration(seconds: 8);
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF080A0F))
      ..addJavaScriptChannel(
        'PulseDeckNative',
        onMessageReceived: _onSessionMessage,
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageFinished: _onPageFinished,
          onSslAuthError: _handleSslAuthError,
        ),
      );
    _startWebServer();
    _connectivitySubscription = _connectivity.onConnectivityChanged.listen((_) {
      if (!_isForeground) return;
      _resetPhoneApiClient();
      unawaited(_checkHostAndReconnect());
    });
    if (_isForeground) _resumeForegroundTasks();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground == _isForeground) return;
    _isForeground = foreground;
    unawaited(_setDashboardVisibility(foreground));
    if (foreground) {
      _resumeForegroundTasks();
    } else {
      _reconnectPending = false;
      _presenceTimer?.cancel();
      _presenceTimer = null;
      _routeMonitorTimer?.cancel();
      _routeMonitorTimer = null;
    }
  }

  void _resumeForegroundTasks() {
    if (!_isForeground || !mounted) return;
    _presenceTimer?.cancel();
    _presenceTimer = Timer.periodic(const Duration(seconds: 8), (_) {
      if (_isForeground) unawaited(_syncPhonePresence());
    });
    _routeMonitorTimer?.cancel();
    _routeMonitorTimer = Platform.isAndroid
        ? Timer.periodic(const Duration(seconds: 4), (_) {
            if (_isForeground)
              unawaited(_checkHostAndReconnect(routeOnly: true));
          })
        : null;
    unawaited(_syncPhonePresence());
    unawaited(_checkHostAndReconnect());
  }

  Future<void> _setDashboardVisibility(bool visible) async {
    try {
      await _controller.runJavaScript(
        'window.__pulsedeckAppVisible = $visible; document.dispatchEvent(new Event("visibilitychange"));',
      );
    } catch (_) {
      // The WebView may not have finished loading when Android pauses it.
    }
  }

  @override
  void didUpdateWidget(covariant WebDashboard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.session.host != widget.session.host) {
      _resetPhoneApiClient();
      _sessionBootstrapped = false;
      unawaited(_controller.runJavaScript('window.location.reload()'));
    }
  }

  void _resetPhoneApiClient() {
    _phoneApiClient.close(force: true);
    _phoneApiClient = _createPinnedHttpClient(
      widget.session.certificateFingerprint,
    )..connectionTimeout = const Duration(seconds: 8);
  }

  Future<Map<String, Object?>> _readPhonePresence() async {
    var battery = 0;
    try {
      battery = await _battery.batteryLevel;
    } catch (_) {
      // Keep presence reporting alive if a device does not expose battery data.
    }
    var wifiConnected = false;
    try {
      final networks = await _connectivity.checkConnectivity();
      wifiConnected = networks.contains(ConnectivityResult.wifi);
    } catch (_) {
      // Network details are optional; the API heartbeat still matters.
    }
    var bluetooth = false;
    try {
      bluetooth = await _peripheral.isBluetoothOn;
    } catch (_) {
      // Unsupported adapters report Bluetooth as unavailable.
    }
    final viaUsb = Uri.tryParse(widget.session.host)?.host == '127.0.0.1';
    return {
      'battery': battery.clamp(0, 100).toInt(),
      'wifi_connected': wifiConnected,
      'bluetooth_enabled': bluetooth,
      // BLE is an optional presence channel. Dashboard control requests always
      // use the pinned HTTPS API, so report that API route independently.
      'connection_type': viaUsb ? 'usb' : 'wifi',
    };
  }

  Future<Map<String, Object?>?> _signedPresence(
    Map<String, Object?> details,
  ) async {
    final deviceId = widget.session.deviceId;
    if (deviceId == null || deviceId.isEmpty) return null;
    final timestamp = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final wifi = details['wifi_connected'] == true ? 1 : 0;
    final bluetooth = details['bluetooth_enabled'] == true ? 1 : 0;
    final message =
        '$deviceId|$timestamp|${details['battery']}|$wifi|$bluetooth|${details['connection_type']}';
    final tokenHash = sha256.convert(utf8.encode(widget.session.token)).bytes;
    final signature = Hmac(
      sha256,
      tokenHash,
    ).convert(utf8.encode(message)).toString();
    return {
      ...details,
      'device_id': deviceId,
      'timestamp': timestamp,
      'signature': signature,
    };
  }

  Future<void> _syncPhonePresence() async {
    if (!_isForeground || _presenceSyncing) return;
    _presenceSyncing = true;
    try {
      final details = await _readPhonePresence();
      final bleDetails = await _signedPresence(details);
      final api = PulseDeckApi(
        widget.session.host,
        certificateFingerprint: widget.session.certificateFingerprint,
      );
      try {
        await api.reportPresence(widget.session.token, details);
        _presenceStatus.value =
            'Battery and connection details are synced to this PC';
      } finally {
        api.close();
      }
      try {
        if (bleDetails != null && await _peripheral.isSubscribed) {
          await _sendBluetoothPayload(utf8.encode(jsonEncode(bleDetails)));
        }
      } catch (_) {
        // BLE is optional; HTTP presence remains the primary status path.
      }
    } catch (error) {
      _presenceStatus.value = 'Phone details sync failed: $error';
      unawaited(_checkHostAndReconnect());
    } finally {
      _presenceSyncing = false;
    }
  }

  Future<void> _sendBluetoothPayload(List<int> message) async {
    const chunkSize = 14;
    final total = (message.length / chunkSize).ceil();
    final id = DateTime.now().millisecondsSinceEpoch & 0xff;
    for (var index = 0; index < total; index++) {
      final start = index * chunkSize;
      final end = (start + chunkSize).clamp(0, message.length);
      final frame = Uint8List(6 + end - start)
        ..[0] = 0x50
        ..[1] = 0x44
        ..[2] = 1
        ..[3] = id
        ..[4] = index
        ..[5] = total;
      frame.setRange(6, frame.length, message, start);
      await _peripheral.sendData(frame);
    }
  }

  Future<void> _startBluetoothLink() async {
    var permission = await _peripheral.hasPermission();
    if (permission == PeripheralBluetoothState.denied) {
      permission = await _peripheral.requestPermission();
    }
    if (permission == PeripheralBluetoothState.turnedOff) {
      final enabled = await _peripheral.enableBluetooth(askUser: true);
      if (!enabled) {
        if (mounted)
          setState(() => _bluetoothMessage = 'Turn on Bluetooth to continue');
        return;
      }
    } else if (permission != PeripheralBluetoothState.granted &&
        permission != PeripheralBluetoothState.ready) {
      if (mounted)
        setState(() => _bluetoothMessage = 'Bluetooth permission is required');
      return;
    }

    _bleWriteSubscription ??= _peripheral.onDataReceived.listen((bytes) {
      if (utf8.decode(bytes, allowMalformed: true).contains('PING')) {
        unawaited(_syncPhonePresence());
      }
    });
    try {
      final state = await _peripheral.start(
        advertiseData: const AndroidAdvertiseData(
          serviceUuid: _phoneBleServiceUuid,
        ),
        androidSettings: const AndroidAdvertiseSettings(
          advertiseSettings: AdvertiseSettings(connectable: true),
        ),
        gattServer: const GattServerSettings(),
      );
      final active =
          state == PeripheralBluetoothState.ready ||
          state == PeripheralBluetoothState.granted;
      if (mounted) {
        setState(() {
          _bluetoothAdvertising = active;
          _bluetoothMessage = active
              ? 'Bluetooth link is advertising from this phone'
              : 'Could not start the Bluetooth link';
        });
      }
    } on Object catch (error) {
      if (mounted)
        setState(() => _bluetoothMessage = 'Bluetooth could not start: $error');
    }
  }

  Future<void> _stopBluetoothLink() async {
    await _peripheral.stop();
    await _bleWriteSubscription?.cancel();
    _bleWriteSubscription = null;
    if (mounted) {
      setState(() {
        _bluetoothAdvertising = false;
        _bluetoothMessage = 'Bluetooth link is off';
      });
    }
  }

  Future<void> _checkHostAndReconnect({bool routeOnly = false}) async {
    if (!_isForeground || !mounted) return;
    if (_reconnecting) {
      if (!routeOnly) _reconnectPending = true;
      return;
    }
    _reconnecting = true;
    try {
      const usbHost = 'https://127.0.0.1:$_phoneApiPort';
      final usbRouteEnabled = Platform.isAndroid;
      final usingUsb = usbRouteEnabled && widget.session.host == usbHost;
      final usbAvailable =
          usbRouteEnabled &&
          await _isPulseDeckHost(
            usbHost,
            widget.session.certificateFingerprint,
          );
      if (routeOnly && usbRouteEnabled && usingUsb == usbAvailable) return;
      if (!usingUsb && usbAvailable) {
        if (mounted) {
          await widget.onSessionChanged(
            widget.session.copyWith(
              host: usbHost,
              wifiFallbackHost:
                  widget.session.host.startsWith('https://127.0.0.1:')
                  ? widget.session.wifiFallbackHost
                  : widget.session.host,
            ),
          );
        }
        return;
      }
      // The USB probe above already checks this exact saved route. Avoid paying
      // the longer API request timeout a second time when its reverse is gone.
      final usbRouteAlreadyFailed = usingUsb && !usbAvailable;
      if (!usbRouteAlreadyFailed) {
        final api = PulseDeckApi(
          widget.session.host,
          certificateFingerprint: widget.session.certificateFingerprint,
        );
        try {
          await api.status(widget.session.token);
          return;
        } catch (_) {
          // The saved host may have changed networks; search the current subnet.
        } finally {
          api.close();
        }
      }
      final fallbackHost = widget.session.wifiFallbackHost;
      if (usbRouteAlreadyFailed &&
          fallbackHost != null &&
          await _isPulseDeckHost(
            fallbackHost,
            widget.session.certificateFingerprint,
          )) {
        if (mounted) {
          await widget.onSessionChanged(
            widget.session.copyWith(
              host: fallbackHost,
              wifiFallbackHost: fallbackHost,
            ),
          );
        }
        return;
      }
      final candidate = await discoverPulseDeckHost(
        expectedFingerprint: widget.session.certificateFingerprint,
        checkUsb: !usbRouteAlreadyFailed,
      );
      if (candidate != null &&
          candidate.host != widget.session.host &&
          mounted) {
        await widget.onSessionChanged(
          widget.session.copyWith(
            host: candidate.host,
            wifiFallbackHost: candidate.host.startsWith('https://127.0.0.1:')
                ? widget.session.wifiFallbackHost
                : candidate.host,
          ),
        );
      }
    } finally {
      _reconnecting = false;
      if (_reconnectPending && _isForeground) {
        _reconnectPending = false;
        Timer.run(() => unawaited(_checkHostAndReconnect()));
      }
    }
  }

  Future<void> _probeUsbRoute() async {
    if (!Platform.isAndroid) return;
    _usbRouteStatus.value = 'Checking the pinned USB route';
    final reachable = await _isPulseDeckHost(
      'https://127.0.0.1:$_phoneApiPort',
      widget.session.certificateFingerprint,
    );
    _usbRouteStatus.value = reachable
        ? 'Pinned USB API is reachable'
        : 'USB route unavailable · connect USB and enable ADB reverse on the PC';
  }

  Future<void> _showPhoneTools() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: const Color(0xFF17191F),
      builder: (context) => SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 20, 20, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                widget.session.deviceName ?? 'PulseDeck phone',
                style: const TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 5),
              const Text(
                'Dashboard route and phone presence sync automatically.',
                style: TextStyle(color: Colors.white60, fontSize: 12),
              ),
              const SizedBox(height: 16),
              ValueListenableBuilder<String>(
                valueListenable: _dashboardStatus,
                builder: (context, status, _) => Text(
                  status,
                  style: TextStyle(
                    color: status.startsWith('Dashboard offline')
                        ? const Color(0xFFFF987A)
                        : Colors.white60,
                    fontSize: 11,
                  ),
                ),
              ),
              if (Platform.isAndroid) ...[
                const SizedBox(height: 8),
                ValueListenableBuilder<String>(
                  valueListenable: _usbRouteStatus,
                  builder: (context, status, _) => Text(
                    status,
                    style: const TextStyle(color: Colors.white60, fontSize: 11),
                  ),
                ),
                TextButton.icon(
                  onPressed: () => unawaited(_probeUsbRoute()),
                  icon: const Icon(Icons.usb, size: 16),
                  label: const Text('Check USB route'),
                ),
              ],
              const SizedBox(height: 6),
              ValueListenableBuilder<String>(
                valueListenable: _layoutSyncStatus,
                builder: (context, status, _) => Text(
                  status,
                  style: const TextStyle(color: Colors.white60, fontSize: 11),
                ),
              ),
              ValueListenableBuilder<String>(
                valueListenable: _presenceStatus,
                builder: (context, status, _) => Text(
                  status,
                  style: TextStyle(
                    color: status.startsWith('Phone details sync failed')
                        ? const Color(0xFFFF987A)
                        : Colors.white60,
                    fontSize: 11,
                  ),
                ),
              ),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: () => _bluetoothAdvertising
                    ? unawaited(_stopBluetoothLink())
                    : unawaited(_startBluetoothLink()),
                icon: Icon(
                  _bluetoothAdvertising
                      ? Icons.bluetooth_connected
                      : Icons.bluetooth,
                ),
                label: Text(
                  _bluetoothAdvertising
                      ? 'Stop Bluetooth link'
                      : 'Start Bluetooth link',
                ),
              ),
              const SizedBox(height: 8),
              Text(
                _bluetoothMessage,
                style: const TextStyle(color: Colors.white60, fontSize: 11),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _startWebServer() async {
    try {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 5173);
      _server = server;
      server.listen(
        (request) => unawaited(_serveWebAsset(request)),
        onError: (Object error, StackTrace stackTrace) {
          if (mounted)
            setState(() => _error = 'Local dashboard server error: $error');
        },
      );
      await _controller.loadRequest(
        Uri.parse('$_webOrigin/?pulsedeckMobile=1'),
      );
    } on Object catch (error) {
      if (mounted) setState(() => _error = error.toString());
    }
  }

  Future<void> _serveWebAsset(HttpRequest request) async {
    final path = request.uri.path;
    if (path == '/api' || path.startsWith('/api/')) {
      await _proxyApiRequest(request);
      return;
    }
    final isAsset = path.startsWith('/assets/');
    final assetPath = isAsset
        ? 'assets/web${Uri.decodeComponent(path)}'
        : 'assets/web/index.html';
    if (assetPath.split('/').contains('..')) {
      request.response.statusCode = HttpStatus.forbidden;
      await request.response.close();
      return;
    }

    try {
      final data = await rootBundle.load(assetPath);
      final extension = assetPath.split('.').last.toLowerCase();
      request.response.headers.contentType = switch (extension) {
        'html' => ContentType.html,
        'js' => ContentType('application', 'javascript', charset: 'utf-8'),
        'css' => ContentType('text', 'css', charset: 'utf-8'),
        'svg' => ContentType('image', 'svg+xml'),
        'png' => ContentType('image', 'png'),
        'jpg' || 'jpeg' => ContentType('image', 'jpeg'),
        'webp' => ContentType('image', 'webp'),
        'woff' => ContentType('font', 'woff'),
        'woff2' => ContentType('font', 'woff2'),
        'json' => ContentType.json,
        'ico' => ContentType('image', 'x-icon'),
        _ => ContentType.binary,
      };
      request.response.headers.set('Cache-Control', 'no-cache');
      request.response.add(
        data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
      );
      await request.response.close();
    } on FlutterError {
      request.response.statusCode = HttpStatus.notFound;
      await request.response.close();
    } on SocketException {
      // The WebView may be shutting down while an asset request is in flight.
    }
  }

  bool _hasValidLocalProxyKey(String? supplied) {
    if (supplied == null || supplied.length != _localApiProxyKey.length) {
      return false;
    }
    var difference = 0;
    for (var index = 0; index < supplied.length; index++) {
      difference |=
          supplied.codeUnitAt(index) ^ _localApiProxyKey.codeUnitAt(index);
    }
    return difference == 0;
  }

  String _describePhoneProxyError(Object error) {
    if (error is HandshakeException) {
      return 'Pinned TLS verification failed while contacting the PC';
    }
    if (error is SocketException) {
      final code = error.osError?.errorCode;
      return code == null
          ? 'The selected PC route is unreachable'
          : 'The selected PC route is unreachable (network error $code)';
    }
    if (error is TimeoutException) return 'The PC API request timed out';
    if (error is HttpException) {
      final detail = error.message.trim();
      return detail.isEmpty
          ? 'The PC returned an invalid HTTP response'
          : 'The PC returned an invalid HTTP response: ${detail.substring(0, math.min(detail.length, 96))}';
    }
    return 'The phone API bridge failed (${error.runtimeType})';
  }

  Future<HttpClientResponse> _sendPhoneApiRequest(
    HttpRequest incoming,
    Uri upstreamUri,
  ) async {
    final outgoing = await _phoneApiClient.openUrl(
      incoming.method,
      upstreamUri,
    );
    outgoing.followRedirects = false;
    for (final name in const [
      'accept',
      'content-type',
      'x-api-token',
      'last-event-id',
      'if-none-match',
      'range',
    ]) {
      final values = incoming.headers[name] ?? const <String>[];
      for (final value in values) {
        outgoing.headers.add(name, value);
      }
    }
    if (incoming.contentLength == 0) {
      outgoing.contentLength = 0;
    } else {
      await outgoing.addStream(incoming);
    }
    return outgoing.close();
  }

  Future<void> _proxyApiRequest(HttpRequest incoming) async {
    var responseStarted = false;
    try {
      if (!_hasValidLocalProxyKey(
        incoming.headers.value('x-pulsedeck-local-proxy'),
      )) {
        incoming.response
          ..statusCode = HttpStatus.forbidden
          ..headers.contentType = ContentType.json
          ..write('{"detail":"This local API bridge is private to PulseDeck"}');
        await incoming.response.close();
        return;
      }

      final upstreamUri = Uri.parse(widget.session.host).replace(
        path: incoming.uri.path,
        query: incoming.uri.hasQuery ? incoming.uri.query : null,
        fragment: '',
      );
      late HttpClientResponse upstream;
      try {
        upstream = await _sendPhoneApiRequest(incoming, upstreamUri);
      } on Object catch (error) {
        final canRetryRead =
            incoming.method == 'GET' &&
            incoming.contentLength == 0 &&
            incoming.uri.path != '/api/stream' &&
            (error is HttpException ||
                error is SocketException ||
                error is TimeoutException);
        if (!canRetryRead) rethrow;
        _resetPhoneApiClient();
        upstream = await _sendPhoneApiRequest(incoming, upstreamUri);
      }
      final downstream = incoming.response;
      downstream.statusCode = upstream.statusCode;
      const hopByHopHeaders = {
        'connection',
        'keep-alive',
        'proxy-authenticate',
        'proxy-authorization',
        'te',
        'trailer',
        'transfer-encoding',
        'upgrade',
        'content-length',
      };
      upstream.headers.forEach((name, values) {
        if (!hopByHopHeaders.contains(name.toLowerCase())) {
          for (final value in values) {
            downstream.headers.add(name, value);
          }
        }
      });
      responseStarted = true;
      await downstream.addStream(upstream);
    } on Object catch (error) {
      if (!responseStarted) {
        incoming.response
          ..statusCode = HttpStatus.badGateway
          ..headers.contentType = ContentType.json
          ..write(jsonEncode({'detail': _describePhoneProxyError(error)}));
      }
    } finally {
      try {
        await incoming.response.close();
      } on Object {
        // The WebView may close the request while an SSE stream is ending.
      }
    }
  }

  Future<void> _onPageFinished(String url) async {
    if (_sessionBootstrapped) return;
    _sessionBootstrapped = true;
    final apiBase = jsonEncode(_webOrigin);
    final proxyKey = jsonEncode(_localApiProxyKey);
    final token = jsonEncode(widget.session.token);
    final username = jsonEncode(widget.session.username);
    final connectionRoute = jsonEncode(
      Uri.tryParse(widget.session.host)?.host == '127.0.0.1' ? 'USB' : 'Wi-Fi',
    );
    try {
      await _controller.runJavaScript('''
        window.__pulsedeckAppVisible = ${_isForeground ? 'true' : 'false'};
        document.dispatchEvent(new Event('visibilitychange'));
        localStorage.setItem('pulsedeck-native-api-base', $apiBase);
        localStorage.setItem('pulsedeck-mobile-connection-route', $connectionRoute);
        localStorage.setItem('pulsedeck-mobile-proxy-key', $proxyKey);
        localStorage.setItem('pulsedeck-api-token', $token);
        localStorage.setItem('pulsedeck-account-username', $username);
        window.__pulsedeckNativeSessionReady = true;
        window.location.reload();
      ''');
    } on Object catch (error) {
      if (mounted) setState(() => _error = error.toString());
    }
  }

  Future<void> _handleSslAuthError(SslAuthError error) async {
    final certificate = error.certificate;
    final expectedFingerprint = _normalizeFingerprint(
      widget.session.certificateFingerprint,
    );
    if (certificate?.data != null &&
        _validFingerprint(expectedFingerprint) &&
        sha256.convert(certificate!.data!).toString() == expectedFingerprint) {
      await error.proceed();
      return;
    }
    await error.cancel();
  }

  Future<void> _onSessionMessage(JavaScriptMessage message) async {
    try {
      final payload = jsonDecode(message.message) as Map<String, dynamic>;
      if (payload['event'] == 'signed_out') {
        await widget.onSessionChanged(null);
      } else if (payload['event'] == 'signed_in') {
        await widget.onSessionChanged(
          MobileSession(
            host: widget.session.host,
            certificateFingerprint: widget.session.certificateFingerprint,
            token: payload['token'] as String,
            username: payload['username'] as String,
          ),
        );
      } else if (payload['event'] == 'phone_tools') {
        await _showPhoneTools();
      } else if (payload['event'] == 'dashboard_connection') {
        final connected = payload['connected'] == true;
        final route = Uri.tryParse(widget.session.host)?.host == '127.0.0.1'
            ? 'USB'
            : 'Wi-Fi';
        final message = (payload['message'] as String? ?? '').trim();
        _dashboardStatus.value = connected
            ? 'Dashboard online via $route'
            : 'Dashboard offline via $route${message.isEmpty ? '' : ': $message'}';
      } else if (payload['event'] == 'phone_settings_sync') {
        final available = payload['available'] == true;
        final workspaces = (payload['workspaceCount'] as num?)?.toInt() ?? 0;
        final layouts = (payload['layoutCount'] as num?)?.toInt() ?? 0;
        final message = (payload['message'] as String? ?? '').trim();
        _layoutSyncStatus.value = available
            ? 'Phone layouts synced from PC · $workspaces workspaces · $layouts saved layouts'
            : 'Phone layouts unavailable${message.isEmpty ? '' : ': $message'}';
      }
    } on Object catch (error) {
      if (mounted) setState(() => _error = error.toString());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _isForeground = false;
    _reconnectPending = false;
    _presenceTimer?.cancel();
    _routeMonitorTimer?.cancel();
    _phoneApiClient.close(force: true);
    _presenceStatus.dispose();
    _dashboardStatus.dispose();
    _usbRouteStatus.dispose();
    _layoutSyncStatus.dispose();
    unawaited(_connectivitySubscription?.cancel());
    unawaited(_bleWriteSubscription?.cancel());
    if (_bluetoothAdvertising) unawaited(_peripheral.stop());
    final server = _server;
    if (server != null) unawaited(server.close(force: true));
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_error != null) {
      return Scaffold(
        backgroundColor: _background,
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(
              'Could not load the PulseDeck dashboard.\n$_error',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white70),
            ),
          ),
        ),
      );
    }
    return Scaffold(
      backgroundColor: _background,
      body: SafeArea(child: WebViewWidget(controller: _controller)),
    );
  }
}
