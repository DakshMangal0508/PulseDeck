import Flutter
import Network
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var discoveryChannel: FlutterMethodChannel?
  private var discoveryService: PulseDeckBonjourDiscovery?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "PulseDeckBonjourDiscovery")
    let service = PulseDeckBonjourDiscovery()
    let channel = FlutterMethodChannel(
      name: "pulsedeck/discovery",
      binaryMessenger: registrar.messenger()
    )
    discoveryService = service
    discoveryChannel = channel
    channel.setMethodCallHandler { [weak service] call, result in
      guard let service else {
        result(FlutterError(code: "discovery_unavailable", message: "Bonjour discovery is unavailable.", details: nil))
        return
      }
      service.handle(call, result: result)
    }
  }
}

private final class PulseDeckBonjourDiscovery {
  private var browser: NWBrowser?
  private var connections: [NWConnection] = []
  private var deadline: DispatchWorkItem?
  private var pendingResult: FlutterResult?
  private var expectedFingerprint: String?
  private var seenEndpoints = Set<String>()
  private var candidates = [[String: Any]]()

  func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    guard call.method == "discover" else {
      result(FlutterMethodNotImplemented)
      return
    }
    guard pendingResult == nil else {
      result(FlutterError(code: "discovery_busy", message: "PulseDeck discovery is already running.", details: nil))
      return
    }

    let arguments = call.arguments as? [String: Any]
    expectedFingerprint = (arguments?["expectedFingerprint"] as? String)
      .map { $0.replacingOccurrences(of: ":", with: "").lowercased() }
    seenEndpoints.removeAll(keepingCapacity: true)
    candidates.removeAll(keepingCapacity: true)
    pendingResult = result

    let parameters = NWParameters.tcp
    let browser = NWBrowser(
      for: .bonjourWithTXTRecord(type: "_pulsedeck._tcp", domain: "local."),
      using: parameters
    )
    self.browser = browser
    browser.stateUpdateHandler = { [weak self] state in
      if case .failed = state { self?.finish() }
    }
    browser.browseResultsChangedHandler = { [weak self] results, _ in
      guard let self else { return }
      for result in results {
        self.resolve(result)
      }
    }
    browser.start(queue: .main)

    let timeout = DispatchWorkItem { [weak self] in self?.finish() }
    deadline = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5, execute: timeout)
  }

  private func resolve(_ result: NWBrowser.Result) {
    guard seenEndpoints.count < 8 else { return }
    guard case .bonjour(let txtRecord) = result.metadata else { return }
    let fingerprint = (txtRecord.dictionary["fingerprint"] ?? "")
      .replacingOccurrences(of: ":", with: "")
      .lowercased()
    guard fingerprint.count == 64,
          fingerprint.allSatisfy({ $0.isHexDigit }),
          expectedFingerprint == nil || fingerprint == expectedFingerprint else { return }

    let key = String(describing: result.endpoint)
    guard seenEndpoints.insert(key).inserted else { return }
    let connection = NWConnection(to: result.endpoint, using: .tcp)
    connections.append(connection)
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      guard let self, let connection else { return }
      switch state {
      case .ready:
        if let remote = connection.currentPath?.remoteEndpoint,
           case let .hostPort(host, port) = remote,
           let hostName = self.hostName(host) {
          self.candidates.append([
            "host": hostName,
            "port": Int(port.rawValue),
            "fingerprint": fingerprint,
          ])
        }
        connection.cancel()
        self.connections.removeAll { $0 === connection }
      case .failed, .cancelled:
        self.connections.removeAll { $0 === connection }
      default:
        break
      }
    }
    connection.start(queue: .main)
  }

  private func hostName(_ host: NWEndpoint.Host) -> String? {
    switch host {
    case .name(let name, _):
      return name.hasSuffix(".") ? String(name.dropLast()) : name
    case .ipv4(let address):
      return String(describing: address)
    case .ipv6(let address):
      return String(describing: address)
    @unknown default:
      return nil
    }
  }

  private func finish() {
    guard let result = pendingResult else { return }
    pendingResult = nil
    deadline?.cancel()
    deadline = nil
    browser?.cancel()
    browser = nil
    for connection in connections { connection.cancel() }
    connections.removeAll()
    expectedFingerprint = nil
    result(candidates)
  }
}
