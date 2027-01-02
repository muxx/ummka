#import <XCTest/XCTest.h>
#import <notify.h>

@interface LaunchTests : XCTestCase
@end

@implementation LaunchTests

- (void)stopApp:(XCUIApplication *)app {
    [app terminate];
    XCTAssertTrue([app waitForState:XCUIApplicationStateNotRunning timeout:10]);
}

- (XCUIApplication *)sessionProbe {
    XCUIApplication *app = [[XCUIApplication alloc] initWithBundleIdentifier:@"io.github.muxx.ummka.dev.keychain"];
    // launch implicitly terminates a running instance. Never start a test
    // by shutting down the previous test's process.
    XCTAssertEqual(app.state, XCUIApplicationStateNotRunning);
    __weak LaunchTests *test = self;
    [self addTeardownBlock:^{
        if (app.state != XCUIApplicationStateNotRunning) {
            [test stopApp:app];
        }
    }];
    return app;
}

- (void)testServerAddressAfterRelaunch {
    self.continueAfterFailure = NO;
    // The test runner has no host target. Exercise the package installed by simctl.
    XCUIApplication *app = [[XCUIApplication alloc] initWithBundleIdentifier:@"io.github.muxx.ummka.dev.ios"];
    NSString *first = @"chat.example.test";
    // WKWebView can expose the HTML identifier or the associated localized label.
    NSPredicate *server = [NSPredicate predicateWithFormat:
        @"identifier == %@ OR label IN %@ OR placeholderValue == %@",
        @"server-address", @[@"Server address", @"Адрес сервера"], @"chat.example.org/mattermost"];
    for (NSString *address in @[first, @"other.example.test"]) {
        [app launch];
        // A cold iPad can draw the form before WebKit publishes its accessibility subtree.
        // Query by the server field itself, independent of the accessibility container.
        NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
        XCUIElementQuery *fields = [app.textFields matchingPredicate:server];
        XCUIElement *field = fields.firstMatch;
        if (![field waitForExistenceWithTimeout:90]) {
            XCTFail(@"Server address did not appear. Application hierarchy: %@", app.debugDescription);
            return;
        }
        NSLog(@"Server field available after %.1f seconds", NSProcessInfo.processInfo.systemUptime - start);
        NSPredicate *ready = [NSPredicate predicateWithFormat:@"hittable == YES"];
        [self expectationForPredicate:ready evaluatedWithObject:field handler:nil];
        [self waitForExpectationsWithTimeout:20 handler:nil];
        [field tap];
        // During a cold iPad launch WKWebView can replace the focused node
        // before the keyboard arrives. Reacquire the target once if necessary.
        if (![app.keyboards.firstMatch waitForExistenceWithTimeout:5]) {
            [fields.firstMatch tap];
        }
        // The second launch is allowed to restore a draft.
        if ([field.value isEqual:first]) {
            [app typeKey:@"a" modifierFlags:XCUIKeyModifierCommand];
        }
        // Send through the active responder, then check the exact target below.
        [app typeText:address];
        // WebKit can replace the accessibility node while the iPad keyboard opens.
        // Match the exact value on a fresh snapshot of the server field.
        XCUIElement *entered = [fields matchingPredicate:[NSPredicate predicateWithFormat:@"value == %@", address]].firstMatch;
        XCTAssertTrue([entered waitForExistenceWithTimeout:30], @"Expected %@, found %@", address, fields.firstMatch.debugDescription);
        // Negative control: finding a field alone cannot satisfy the value check.
        XCUIElement *absent = [fields matchingPredicate:[NSPredicate predicateWithFormat:@"value == %@", @"absent.example.test"]].firstMatch;
        XCTAssertFalse([absent waitForExistenceWithTimeout:0.3]);
        [self stopApp:app];
    }
}

- (void)testWebViewMultilineText {
    self.continueAfterFailure = NO;
    XCUIApplication *app = [self sessionProbe];
    app.launchEnvironment = @{@"UMMKA_IOS_SESSION_CHECK": @"keyboard"};
    [app launch];
    XCUIElement *field = app.textViews[@"Keyboard probe"];
    XCTAssertTrue([field waitForExistenceWithTimeout:60], @"%@", app.debugDescription);
    XCUIElement *button = app.buttons[@"Dismiss keyboard probe"];
    XCTAssertTrue([button waitForExistenceWithTimeout:10]);
    CGFloat restingBottom = CGRectGetMaxY(button.frame);
    XCTAssertGreaterThan(restingBottom, CGRectGetMidY(app.frame));
    [field tap];
    XCUIElement *keyboard = app.keyboards.firstMatch;
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:15]);
    [app typeText:@"1\n2"];
    XCUIElement *typed = app.textViews[@"Two lines"];
    XCTAssertTrue([typed waitForExistenceWithTimeout:10], @"%@", app.debugDescription);
    XCTAssertTrue(keyboard.exists);
    CGFloat keyboardTop = CGRectGetMinY(keyboard.frame);
    XCTAssertLessThan(keyboardTop, restingBottom);
    XCTAssertTrue(typed.hittable);
    XCTAssertTrue(button.hittable);
    XCTAssertLessThanOrEqual(CGRectGetMaxY(typed.frame), keyboardTop);
    XCTAssertLessThanOrEqual(CGRectGetMaxY(button.frame), keyboardTop);
    CGFloat typingGap = keyboardTop - CGRectGetMaxY(button.frame);
    NSLog(@"Editor bottom %.1f, keyboard top %.1f, resting bottom %.1f",
          CGRectGetMaxY(button.frame), keyboardTop, restingBottom);
    [button tap];
    XCTAssertTrue([keyboard waitForNonExistenceWithTimeout:15]);
    NSPredicate *restored = [NSPredicate predicateWithBlock:^BOOL(XCUIElement *item, NSDictionary *bindings) {
        return fabs(CGRectGetMaxY(item.frame) - restingBottom) <= 2;
    }];
    [self expectationForPredicate:restored evaluatedWithObject:button handler:nil];
    [self waitForExpectationsWithTimeout:10 handler:nil];
    XCTAssertTrue(typed.exists);

    XCUICoordinate *edge = [[app coordinateWithNormalizedOffset:CGVectorMake(0, 0.4)]
        coordinateWithOffset:CGVectorMake(8, 0)];
    [edge pressForDuration:0.05 thenDragToCoordinate:[edge coordinateWithOffset:CGVectorMake(215, 0)]];
    XCTAssertTrue([app.buttons[@"Edge returned"] waitForExistenceWithTimeout:10], @"%@", app.debugDescription);

    // iPhone 17 has horizontal safe areas in landscape. The same workspace
    // must return to the portrait edges without recreating the editor.
    if (CGRectGetWidth(app.frame) < 520) {
        for (NSString *pose in @[@"Landscape", @"Portrait"]) {
            BOOL wide = [pose isEqualToString:@"Landscape"];
            XCUIDevice.sharedDevice.orientation = wide ? UIDeviceOrientationLandscapeLeft : UIDeviceOrientationPortrait;
            NSPredicate *aligned = [NSPredicate predicateWithFormat:@"label BEGINSWITH %@", [pose stringByAppendingString:@" aligned "]];
            XCUIElement *control = [app.buttons matchingPredicate:aligned].firstMatch;
            XCTAssertTrue([control waitForExistenceWithTimeout:10], @"%@", app.debugDescription);
            NSLog(@"Workspace edges %@", control.label);
            XCTAssertEqual(CGRectGetWidth(app.frame) > CGRectGetHeight(app.frame), wide);
            XCTAssertTrue(typed.hittable);
            XCTAssertTrue(control.hittable);
        }
    }

    // Switch apps with the editor active. UIKit may restore or dismiss the keyboard.
    [typed tap];
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:15]);
    NSPredicate *probe = [NSPredicate predicateWithFormat:@"label == %@ OR label BEGINSWITH %@", @"Edge returned", @"Portrait aligned "];
    XCUIElement *action = [app.buttons matchingPredicate:probe].firstMatch;
    NSLog(@"Before Home: editor bottom %.1f, keyboard top %.1f, original gap %.1f",
          CGRectGetMaxY(action.frame), CGRectGetMinY(keyboard.frame), typingGap);
    [XCUIDevice.sharedDevice pressButton:XCUIDeviceButtonHome];
    // Passing the app as the predicate object makes XCTest request its UI
    // snapshot for diagnostics after Home. Only query the process state.
    NSPredicate *background = [NSPredicate predicateWithBlock:^BOOL(id object, NSDictionary *bindings) {
        XCUIApplicationState state = app.state;
        return state == XCUIApplicationStateRunningBackground ||
               state == XCUIApplicationStateRunningBackgroundSuspended;
    }];
    [self expectationForPredicate:background evaluatedWithObject:nil handler:nil];
    [self waitForExpectationsWithTimeout:15 handler:nil];
    // RunningBackground can precede WebKit processing the visibility change.
    // Allow a full suspension cycle. XCTest may keep the process runnable.
    BOOL suspended = [app waitForState:XCUIApplicationStateRunningBackgroundSuspended timeout:10];
    NSLog(@"Background before activation: %@, state %ld", suspended ? @"suspended" : @"running", (long)app.state);
    XCTAssertTrue([background evaluateWithObject:nil]);
    [app activate];
    XCUIElement *resumed = app.textViews[@"Resumed two lines"];
    XCTAssertTrue([resumed waitForExistenceWithTimeout:15], @"%@", app.debugDescription);
    XCTAssertTrue(resumed.hittable);
    NSPredicate *fits = [NSPredicate predicateWithBlock:^BOOL(XCUIElement *item, NSDictionary *bindings) {
        CGFloat bottom = CGRectGetMaxY(item.frame);
        BOOL visible = keyboard.exists;
        CGFloat top = visible ? CGRectGetMinY(keyboard.frame) : 0;
        BOOL hittable = item.hittable;
        NSLog(@"After activation: editor bottom %.1f, hittable %d, keyboard %d, top %.1f, expected bottom %.1f",
              bottom, hittable, visible, top, visible ? top - typingGap : restingBottom);
        return hittable && (visible
            ? bottom <= top && bottom < restingBottom && fabs(top - bottom - typingGap) <= 2
            : fabs(bottom - restingBottom) <= 2);
    }];
    [self expectationForPredicate:fits evaluatedWithObject:action handler:nil];
    [self waitForExpectationsWithTimeout:15 handler:nil];
}

- (void)testSystemBrowser {
    self.continueAfterFailure = NO;
    XCUIApplication *app = [self sessionProbe];
    app.launchEnvironment = @{@"UMMKA_IOS_SESSION_CHECK": @"browser"};
    [app launch];
    XCUIApplication *system = [[XCUIApplication alloc] initWithBundleIdentifier:@"com.apple.springboard"];
    // The consent alert may belong to the app or SpringBoard. No provider is contacted.
    XCUIElement *prompt = app.alerts.firstMatch;
    XCUIElement *external = system.alerts.firstMatch;
    NSPredicate *visible = [NSPredicate predicateWithBlock:^BOOL(id object, NSDictionary *bindings) {
        return prompt.exists || external.exists;
    }];
    [self expectationForPredicate:visible evaluatedWithObject:app handler:nil];
    [self waitForExpectationsWithTimeout:60 handler:nil];
    XCUIElement *alert = prompt.exists ? prompt : external;
    XCTAssertTrue([alert.debugDescription containsString:@"127.0.0.1"], @"%@", alert.debugDescription);
    XCTAssertEqual(notify_post("app.ummka.check.visible"), NOTIFY_STATUS_OK);
    XCTAssertTrue([alert waitForNonExistenceWithTimeout:15]);
    XCTAssertEqual(notify_post("app.ummka.check.gone"), NOTIFY_STATUS_OK);
    XCTAssertTrue([alert waitForExistenceWithTimeout:20]);
    XCTAssertTrue([alert.debugDescription containsString:@"127.0.0.1"]);
    // Dismissal can precede the cancellation callback and its receipt.
    [self expectProbeResult];
    [alert.buttons[@"Cancel"] tap];
    XCTAssertTrue([alert waitForNonExistenceWithTimeout:15]);
    [self waitForExpectationsWithTimeout:20 handler:nil];
}

- (void)expectProbeResult {
    XCTestExpectation *done = [self expectationWithDescription:@"Session probe finished"];
    __block int token = NOTIFY_TOKEN_INVALID;
    XCTAssertEqual(notify_register_dispatch("app.ummka.check.finished", &token,
        dispatch_get_main_queue(), ^(int registration) {
            if (token == NOTIFY_TOKEN_INVALID) return;
            notify_cancel(registration);
            token = NOTIFY_TOKEN_INVALID;
            [done fulfill];
        }), NOTIFY_STATUS_OK);
    // A failed assertion before the callback must not leak into the next test.
    [self addTeardownBlock:^{
        if (token != NOTIFY_TOKEN_INVALID) notify_cancel(token);
        token = NOTIFY_TOKEN_INVALID;
    }];
}

- (void)testNativePassword {
    self.continueAfterFailure = NO;
    XCUIApplication *app = [self sessionProbe];
    app.launchEnvironment = @{@"UMMKA_IOS_SESSION_CHECK": @"password"};
    [app launch];
    XCUIElement *login = app.textFields[@"Почта или имя пользователя"];
    XCUIElement *secret = app.secureTextFields[@"Пароль"];
    XCUIElement *submit = app.buttons[@"Войти"];
    XCTAssertTrue([login waitForExistenceWithTimeout:60]);
    XCTAssertTrue(secret.exists);
    XCTAssertFalse(submit.enabled);
    XCTAttachment *image = [XCTAttachment attachmentWithScreenshot:app.screenshot];
    image.name = @"PasswordEntry";
    image.lifetime = XCTAttachmentLifetimeKeepAlways;
    [self addAttachment:image];
    [login tap];
    XCUIElement *keyboard = app.keyboards.firstMatch;
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
    XCUIElement *required = app.staticTexts[@"Введите логин."];
    [app typeText:@"\n"];
    XCTAssertTrue([required waitForExistenceWithTimeout:5]);
    [app typeText:@" "];
    XCTAssertFalse(required.exists);
    [app typeText:@"\n"];
    XCTAssertTrue([required waitForExistenceWithTimeout:5]);
    [app typeText:@"boris\n"];
    [app typeText:@"\n"];
    XCUIElement *missing = app.staticTexts[@"Введите пароль."];
    XCTAssertTrue([missing waitForExistenceWithTimeout:5]);
    XCTAssertGreaterThanOrEqual(CGRectGetMinY(missing.frame), CGRectGetMaxY(secret.frame));
    XCTAssertLessThanOrEqual(CGRectGetMaxY(missing.frame), CGRectGetMinY(keyboard.frame));
    [app typeText:@"fixture"];
    XCUIElement *brand = app.images[@"password-brand"];
    XCTAssertTrue([brand waitForExistenceWithTimeout:5]);
    XCTAssertGreaterThan(CGRectGetHeight(brand.frame), 0);
    XCTAssertTrue(CGRectContainsRect(app.frame, brand.frame));
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
    XCTAssertGreaterThan(CGRectGetHeight(keyboard.frame), 100);
    XCTAssertFalse(CGRectIntersectsRect(keyboard.frame, brand.frame));
    if (CGRectGetWidth(app.frame) < 520) {
        CGRect back = app.buttons[@"Назад"].frame;
        XCTAssertEqualWithAccuracy(CGRectGetMidY(brand.frame), CGRectGetMidY(back), 2);
        XCTAssertEqualWithAccuracy(CGRectGetMidX(brand.frame), CGRectGetMidX(app.frame), 2);
        XCTAssertLessThanOrEqual(CGRectGetMaxX(back), CGRectGetMinX(brand.frame));
    }
    [app.buttons[@"Показать пароль"] tap];
    XCTAssertTrue(app.textFields[@"Пароль"].exists);
    [app.buttons[@"Скрыть пароль"] tap];
    XCTAssertTrue(secret.exists);
    XCTAssertTrue(submit.enabled);
    [submit tap];
    XCTAssertTrue([app.staticTexts[@"Проверьте логин и пароль."] waitForExistenceWithTimeout:10]);
    XCTAssertEqualObjects(login.value, @" boris");
    // The rejection re-enables the secure field and selects its contents.
    // Wait for the keyboard and type through the current responder, as for
    // Return above. Tapping the password field would undo that selection.
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
    [app typeText:@"locked"];
    XCTAssertEqualObjects(login.value, @" boris");
    [submit tap];
    XCTAssertTrue([app.staticTexts[@"Аккаунт заблокирован. Сбросьте пароль."] waitForExistenceWithTimeout:10]);
    [app typeText:@"directory"];
    [submit tap];
    XCTAssertTrue([app.staticTexts[@"Аккаунт заблокирован. Обратитесь к администратору."] waitForExistenceWithTimeout:10]);
    [app typeText:@"alternate"];
    [submit tap];
    XCTAssertTrue([app.staticTexts[@"Проверьте логин и пароль или выберите другой способ входа."] waitForExistenceWithTimeout:10]);
    [app typeText:@"disabled-user"];
    [submit tap];
    XCTAssertTrue([app.staticTexts[@"Аккаунт деактивирован. Обратитесь к администратору."] waitForExistenceWithTimeout:10]);
    [app typeKey:@"a" modifierFlags:XCUIKeyModifierCommand];
    [app typeText:@" valid "];
    [submit tap];
    XCUIElement *code = app.textFields[@"verification-code"];
    XCUIElement *confirm = app.buttons[@"Подтвердить"];
    XCUIElement *retry = app.buttons[@"Повторить"];
    XCTAssertTrue([code waitForExistenceWithTimeout:10]);
    XCTAssertTrue([code.label containsString:@"boris"]);
    XCTAssertFalse(secret.exists);
    XCTAssertFalse(confirm.enabled);
    XCTAttachment *challenge = [XCTAttachment attachmentWithScreenshot:app.screenshot];
    challenge.name = @"CodeEntry";
    challenge.lifetime = XCTAttachmentLifetimeKeepAlways;
    [self addAttachment:challenge];
    [code tap];
    [app typeText:@"\n"];
    XCTAssertTrue([app.staticTexts[@"Введите код из приложения."] waitForExistenceWithTimeout:5]);
    [app typeText:@"12345"];
    XCTAssertFalse(confirm.enabled);
    [app typeText:@"\n"];
    XCTAssertTrue([app.staticTexts[@"Код состоит из 6 цифр."] waitForExistenceWithTimeout:5]);
    [code typeText:@"6"];
    XCTAssertTrue(confirm.enabled);
    [app typeText:@"\n"];
    XCTAssertTrue([app.staticTexts[@"Неверный код. Введите новый из приложения."] waitForExistenceWithTimeout:10]);
    XCTAssertFalse(confirm.enabled);
    [code typeText:@"456789"];
    [confirm tap];
    XCTAssertTrue([app.staticTexts[@"Сервер занят. Попробуйте ещё раз."] waitForExistenceWithTimeout:10]);
    XCTAssertEqualObjects(code.value, @"456789");
    XCTAssertTrue(retry.enabled);
    [retry tap];
    XCTAssertTrue([app.staticTexts[@"Неверный код. Введите новый из приложения."] waitForExistenceWithTimeout:10]);
    XCTAssertFalse(confirm.enabled);
    [code typeText:@"987654"];
    [confirm tap];
    XCUIElement *refusal = app.staticTexts[@"Проверьте логин и пароль."];
    XCTAssertTrue([refusal waitForExistenceWithTimeout:10]);
    XCTAssertLessThanOrEqual(CGRectGetMaxY(refusal.frame), CGRectGetMinY(login.frame));
    XCTAssertTrue(secret.hittable);
    CGFloat passwordTop = CGRectGetMinY(app.buttons[@"Назад"].frame) + 48;
    XCTAssertGreaterThanOrEqual(CGRectGetMinY(secret.frame), passwordTop - 1);
    XCTAssertLessThanOrEqual(CGRectGetMaxY(secret.frame), passwordTop + 121);
    XCTAssertLessThanOrEqual(CGRectGetMaxY(secret.frame), CGRectGetMinY(keyboard.frame));
    XCTAssertFalse(submit.enabled);
    XCTAssertEqualObjects(login.value, @" boris");
    [secret typeText:@" valid "];
    [submit tap];
    XCTAssertTrue([code waitForExistenceWithTimeout:10]);
    XCTAssertFalse(confirm.enabled);
    [app.buttons[@"Назад"] tap];
    XCTAssertTrue([secret waitForExistenceWithTimeout:10]);
    XCTAssertEqualObjects(login.value, @" boris");
    XCTAssertFalse(submit.enabled);
    [self expectProbeResult];
    [app.buttons[@"Назад"] tap];
    XCTAssertTrue([secret waitForNonExistenceWithTimeout:10]);
    [self waitForExpectationsWithTimeout:20 handler:nil];
    [self stopApp:app];
    app.launchEnvironment = @{@"UMMKA_IOS_SESSION_CHECK": @"password-switch"};
    [app launch];
    XCTAssertTrue([login waitForExistenceWithTimeout:60]);
    [login tap];
    [login typeText:@"boris"];
    [secret tap];
    [secret typeText:@" valid "];
    [submit tap];
    XCTAssertTrue([code waitForExistenceWithTimeout:10]);
    [code typeText:@"456789"];
    [confirm tap];
    XCTAssertTrue([app.staticTexts[@"Сервер занят. Попробуйте ещё раз."] waitForExistenceWithTimeout:10]);
    XCTAssertEqualObjects(code.value, @"456789");
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
    CGFloat top = CGRectGetMinY(app.buttons[@"Назад"].frame) + 48;
    for (XCUIElement *item in @[code, retry]) {
        XCTAssertGreaterThanOrEqual(CGRectGetMinY(item.frame), top - 1);
        XCTAssertLessThanOrEqual(CGRectGetMaxY(item.frame), top + 241);
    }
    [self expectProbeResult];
    XCTAssertEqual(notify_post("app.ummka.check.switch"), NOTIFY_STATUS_OK);
    XCTAssertTrue([code waitForNonExistenceWithTimeout:10]);
    XCTAssertEqual(notify_post("app.ummka.check.reopen"), NOTIFY_STATUS_OK);
    XCUIElement *otherLogin = app.textFields[@"Почта"];
    XCTAssertTrue([otherLogin waitForExistenceWithTimeout:15], @"%@", app.debugDescription);
    XCTAssertTrue(secret.exists);
    XCTAssertFalse([otherLogin.value length]);
    XCTAssertFalse([secret.value length]);
    XCTAssertFalse(submit.enabled);
    [app.buttons[@"Назад"] tap];
    XCTAssertTrue([secret waitForNonExistenceWithTimeout:10]);
    [self waitForExpectationsWithTimeout:20 handler:nil];
    [self stopApp:app];

    app.launchEnvironment = @{@"UMMKA_IOS_SESSION_CHECK": @"password-login"};
    [app launch];
    XCTAssertTrue([login waitForExistenceWithTimeout:60]);
    [login tap];
    [login typeText:@" boris "];
    [secret tap];
    [secret typeText:@"fixture"];
    [submit tap];
    XCUIElement *rejected = app.staticTexts[@"Проверьте логин и пароль."];
    XCTAssertTrue([rejected waitForExistenceWithTimeout:10]);
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
    XCTAssertGreaterThanOrEqual(CGRectGetMinY(secret.frame), CGRectGetMaxY(app.buttons[@"Назад"].frame));
    XCTAssertGreaterThanOrEqual(CGRectGetMinY(rejected.frame), CGRectGetMaxY(secret.frame));
    XCTAssertLessThanOrEqual(CGRectGetMaxY(rejected.frame), CGRectGetMinY(keyboard.frame));
    XCTAttachment *dark = [XCTAttachment attachmentWithScreenshot:app.screenshot];
    dark.name = @"DarkPassword";
    dark.lifetime = XCTAttachmentLifetimeKeepAlways;
    [self addAttachment:dark];
    [secret typeText:@" valid "];
    [self expectProbeResult];
    [submit tap];
    XCTAssertTrue([code waitForExistenceWithTimeout:10]);
    XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
    XCTAssertLessThanOrEqual(CGRectGetMaxY(code.frame), CGRectGetMinY(keyboard.frame));
    XCTAttachment *large = [XCTAttachment attachmentWithScreenshot:app.screenshot];
    large.name = @"DarkCode";
    large.lifetime = XCTAttachmentLifetimeKeepAlways;
    [self addAttachment:large];
    [code tap];
    XCTDarwinNotificationExpectation *pasting = [[XCTDarwinNotificationExpectation alloc]
        initWithNotificationName:@"app.ummka.check.pasting"];
    XCTAssertEqual(notify_post("app.ummka.check.paste"), NOTIFY_STATUS_OK);
    XCTAssertEqual([XCTWaiter waitForExpectations:@[pasting] timeout:5], XCTWaiterResultCompleted);
    XCTNSPredicateExpectation *pasted = [[XCTNSPredicateExpectation alloc]
        initWithPredicate:[NSPredicate predicateWithFormat:@"enabled == YES"] object:confirm];
    XCTAssertEqual([XCTWaiter waitForExpectations:@[pasted] timeout:8], XCTWaiterResultCompleted, @"%@", code.debugDescription);
    XCTAssertEqualObjects(code.value, @"246810");
    BOOL phone = CGRectGetWidth(app.frame) < 520;
    if (phone) {
        XCUIDevice.sharedDevice.orientation = UIDeviceOrientationLandscapeLeft;
        XCTAssertGreaterThan(CGRectGetWidth(app.frame), CGRectGetHeight(app.frame));
    }
    for (int attempt = 0; attempt < 2; attempt++) {
        if (attempt) {
            XCTAssertTrue([app.staticTexts[@"Проверьте связь и повторите вход."] waitForExistenceWithTimeout:10]);
        }
        XCUIElement *action = attempt ? retry : confirm;
        XCTAssertEqualObjects(code.value, @"246810");
        XCTAssertTrue(action.enabled);
        XCTAssertTrue([keyboard waitForExistenceWithTimeout:10]);
        for (XCUIElement *item in @[code, action]) {
            XCTAssertGreaterThanOrEqual(CGRectGetMinY(item.frame), CGRectGetMaxY(app.buttons[@"Назад"].frame));
            XCTAssertLessThanOrEqual(CGRectGetMaxY(item.frame), CGRectGetMinY(keyboard.frame));
        }
        [action tap];
    }
    XCTAssertTrue([code waitForNonExistenceWithTimeout:20]);
    [self waitForExpectationsWithTimeout:20 handler:nil];
    [self stopApp:app];

    if (phone) XCUIDevice.sharedDevice.orientation = UIDeviceOrientationPortrait;
    // Start from the regular WebView. Only the config and license HTTP
    // responses are synthetic. Tap through the actual IPC and registry gate.
    app.launchEnvironment = @{@"UMMKA_IOS_SESSION_CHECK": @"password-method"};
    [app launch];
    XCUIElement *address = [app.textFields matchingPredicate:[NSPredicate predicateWithFormat:
        @"identifier == %@ OR label IN %@ OR placeholderValue == %@",
        @"server-address", @[@"Server address", @"Адрес сервера"], @"chat.example.org/mattermost"]].firstMatch;
    XCTAssertTrue([address waitForExistenceWithTimeout:90]);
    [address tap];
    if (![app.keyboards.firstMatch waitForExistenceWithTimeout:5]) [address tap];
    [app typeText:@"methods.example.test\n"];
    XCUIElement *method = [app.buttons matchingPredicate:
        [NSPredicate predicateWithFormat:@"label IN %@", @[@"Email", @"Почта"]]].firstMatch;
    XCTAssertTrue([method waitForExistenceWithTimeout:30], @"%@", app.debugDescription);
    [method tap];
    XCUIElement *field = [app.secureTextFields matchingPredicate:
        [NSPredicate predicateWithFormat:@"label IN %@", @[@"Password", @"Пароль"]]].firstMatch;
    XCTAssertTrue([field waitForExistenceWithTimeout:20], @"%@", app.debugDescription);
    [[app.buttons matchingPredicate:[NSPredicate predicateWithFormat:
        @"label IN %@", @[@"Back", @"Назад"]]].firstMatch tap];
    XCTAssertTrue([field waitForNonExistenceWithTimeout:10]);
    XCTAssertTrue([method waitForExistenceWithTimeout:10]);
    XCTAssertTrue(method.enabled);
}
@end
