import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    private static weak var current: CAPBridgeViewController?

    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let controller = CAPBridgeViewController()
        Self.current = controller
        return controller
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}

    /// Opens a tapped anbarrpay.com link, such as a fundraiser or payment request, inside the app.
    static func open(link: URL?) {
        guard let link = link, link.scheme == "https", link.host == "anbarrpay.com" else { return }
        DispatchQueue.main.async {
            guard let controller = current else { return }
            controller.loadViewIfNeeded()
            controller.bridge?.webView?.load(URLRequest(url: link))
        }
    }
}
