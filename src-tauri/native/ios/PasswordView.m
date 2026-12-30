#import <UIKit/UIKit.h>
#if TARGET_OS_SIMULATOR && defined(UMMKA_PASSWORD_PROBE)
#import <notify.h>
#endif

typedef void (^PasswordAction)(NSString *, NSString *, NSString *);

@interface UmmkaPasswordView : UIViewController <UITextFieldDelegate>
@property(nonatomic, copy) NSString *attempt, *site, *server, *identifier;
@property(nonatomic, copy) PasswordAction action;
@property(nonatomic) BOOL russian, busy;
@property(nonatomic, strong) UIScrollView *scroll;
@property(nonatomic, strong) UIStackView *card;
@property(nonatomic, strong) UIImageView *sky, *brand;
@property(nonatomic, strong) UIButton *back, *eye, *submit;
@property(nonatomic, strong) UILabel *error, *refusal, *missingLogin, *codeError, *lead, *hint;
@property(nonatomic, strong) NSArray<UIView *> *credentials, *challenge;
@property(nonatomic, strong) UIStackView *row;
@property(nonatomic, strong) UITextField *code;
@property(nonatomic) BOOL confirming;
@property(nonatomic, strong) UITextField *login, *password;
@end

static __weak UmmkaPasswordView *active;

// Use the larger unobstructed band when the floating iPad keyboard moves.
// The scroll view keeps the active field and submit button within reach.
static CGRect visibleBand(CGRect viewport, CGRect keyboard) {
    CGRect overlap = CGRectIntersection(viewport, keyboard);
    if (CGRectIsEmpty(overlap)) return viewport;
    CGFloat above = CGRectGetMinY(overlap) - CGRectGetMinY(viewport);
    CGFloat below = CGRectGetMaxY(viewport) - CGRectGetMaxY(overlap);
    if (below > above) viewport.origin.y = CGRectGetMaxY(overlap);
    viewport.size.height = MAX(1, MAX(above, below));
    return viewport;
}

// Keep the full header together if an undocked keyboard covers Back.
static CGFloat headerTop(CGRect safe, CGRect keyboard) {
    CGRect header = CGRectMake(CGRectGetMinX(safe), CGRectGetMinY(safe), safe.size.width, 48);
    if (CGRectIntersectsRect(header, keyboard) &&
        CGRectGetMaxY(keyboard) + 48 <= CGRectGetMaxY(safe)) return CGRectGetMaxY(keyboard);
    return CGRectGetMinY(safe);
}

static NSString *stripCodeSeparators(NSString *text) {
    NSMutableCharacterSet *separators = [NSCharacterSet.whitespaceCharacterSet mutableCopy];
    [separators addCharactersInString:@"-"];
    return [[text componentsSeparatedByCharactersInSet:separators] componentsJoinedByString:@""];
}

#if TARGET_OS_SIMULATOR && defined(UMMKA_PASSWORD_PROBE)
bool UmmkaPasswordKeyboardCheck(void) {
    CGRect form = CGRectMake(0, 80, 820, 1080);
    CGRect middle = CGRectMake(360, 530, 320, 260);
    CGRect high = CGRectOffset(middle, 0, -415);
    CGRect low = CGRectOffset(middle, 0, 350);
    CGRect corner = CGRectMake(0, 60, 320, 260);
    CGRect back = CGRectMake(4, headerTop(form, corner), 44, 44);
    return [stripCodeSeparators(@"1 2\u00a03\u202f4-56") isEqualToString:@"123456"]
        && !CGRectIntersectsRect(back, corner) && CGRectContainsRect(form, back)
        && headerTop(form, middle) == CGRectGetMinY(form)
        && CGRectGetMaxY(visibleBand(form, middle)) == CGRectGetMinY(middle)
        && CGRectGetMinY(visibleBand(form, high)) == CGRectGetMaxY(high)
        && CGRectGetMaxY(visibleBand(form, low)) == CGRectGetMinY(low)
        && CGRectEqualToRect(visibleBand(form, CGRectZero), form);
}
#endif

@implementation UmmkaPasswordView

- (UILabel *)label:(NSString *)text style:(UIFontTextStyle)style {
    UILabel *label = [UILabel new];
    label.text = text;
    label.numberOfLines = 0;
    label.font = [UIFont preferredFontForTextStyle:style];
    label.adjustsFontForContentSizeCategory = YES;
    [self.card addArrangedSubview:label];
    return label;
}

- (UIButton *)icon:(NSString *)image title:(NSString *)title action:(SEL)action {
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    [button setImage:[UIImage systemImageNamed:image] forState:UIControlStateNormal];
    button.accessibilityLabel = title;
    [button addTarget:self action:action forControlEvents:UIControlEventTouchUpInside];
    button.frame = CGRectMake(0, 0, 44, 44);
    return button;
}

- (UITextField *)field:(NSString *)title type:(UITextContentType)type {
    [self label:title style:UIFontTextStyleSubheadline].isAccessibilityElement = NO;
    UITextField *field = [UITextField new];
    field.accessibilityLabel = title;
    field.textContentType = type;
    field.autocapitalizationType = UITextAutocapitalizationTypeNone;
    field.autocorrectionType = UITextAutocorrectionTypeNo;
    field.spellCheckingType = UITextSpellCheckingTypeNo;
    field.smartQuotesType = UITextSmartQuotesTypeNo;
    field.smartDashesType = UITextSmartDashesTypeNo;
    field.font = [UIFont preferredFontForTextStyle:UIFontTextStyleBody];
    field.adjustsFontForContentSizeCategory = YES;
    field.layer.cornerRadius = 10;
    field.layer.borderWidth = 1;
    field.leftView = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 12, 1)];
    field.leftViewMode = UITextFieldViewModeAlways;
    field.delegate = self;
    NSLayoutConstraint *minimum = [field.heightAnchor constraintGreaterThanOrEqualToConstant:46];
    // UIStackView collapses hidden arranged fields to zero during stage changes.
    minimum.priority = UILayoutPriorityRequired - 1;
    minimum.active = YES;
    [field addTarget:self action:@selector(edited) forControlEvents:UIControlEventEditingChanged];
    [self.card addArrangedSubview:field];
    [self.card setCustomSpacing:16 afterView:field];
    return field;
}

- (UILabel *)errorLabel {
    UILabel *label = [self label:@"" style:UIFontTextStyleSubheadline];
    label.textColor = [UIColor colorWithDynamicProvider:^UIColor *(UITraitCollection *traits) {
        return traits.userInterfaceStyle == UIUserInterfaceStyleDark
            ? [UIColor colorWithRed:1 green:137/255.0 blue:137/255.0 alpha:1]
            : [UIColor colorWithRed:177/255.0 green:35/255.0 blue:48/255.0 alpha:1];
    }];
    label.hidden = YES;
    return label;
}

- (void)addServerHeader {
    NSURL *url = [NSURL URLWithString:self.server];
    NSString *name = self.site.length ? self.site : url.host;
    UILabel *badge = [UILabel new];
    if (name.length) badge.text = [[name substringWithRange:[name rangeOfComposedCharacterSequenceAtIndex:0]] uppercaseString];
    badge.isAccessibilityElement = NO;
    badge.textAlignment = NSTextAlignmentCenter;
    badge.font = [UIFont boldSystemFontOfSize:18];
    badge.textColor = UIColor.whiteColor;
    badge.backgroundColor = [UIColor colorWithRed:0.14 green:0.23 blue:0.38 alpha:1];
    badge.layer.cornerRadius = 12;
    badge.clipsToBounds = YES;
    [badge.widthAnchor constraintEqualToConstant:42].active = YES;
    [badge.heightAnchor constraintEqualToConstant:42].active = YES;

    UILabel *site = [self label:name style:UIFontTextStyleHeadline];
    NSString *display = [self.server hasPrefix:@"https://"] ? [self.server substringFromIndex:8] : self.server;
    UILabel *address = [self label:display style:UIFontTextStyleFootnote];
    address.accessibilityLabel = self.server;
    address.textColor = UIColor.secondaryLabelColor;
    address.lineBreakMode = NSLineBreakByCharWrapping;
    UIStackView *lines = [[UIStackView alloc] initWithArrangedSubviews:@[site, address]];
    lines.axis = UILayoutConstraintAxisVertical;
    lines.spacing = 2;
    UIStackView *header = [[UIStackView alloc] initWithArrangedSubviews:@[badge, lines]];
    header.alignment = UIStackViewAlignmentCenter;
    header.spacing = 12;
    [self.card addArrangedSubview:header];
    [self.card setCustomSpacing:16 afterView:header];
    UIView *rule = [UIView new];
    rule.backgroundColor = UIColor.separatorColor;
    [rule.heightAnchor constraintEqualToConstant:0.5].active = YES;
    [self.card addArrangedSubview:rule];
    [self.card setCustomSpacing:18 afterView:rule];
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor colorWithRed:0.16 green:0.32 blue:0.38 alpha:1];
    self.sky = [UIImageView new];
    self.sky.contentMode = UIViewContentModeScaleAspectFill;
    [self.view addSubview:self.sky];
    self.back = [self icon:@"arrow.left" title:self.russian ? @"Назад" : @"Back" action:@selector(goBack)];
    self.back.tintColor = UIColor.whiteColor;
    [self.view addSubview:self.back];
    self.view.keyboardLayoutGuide.followsUndockedKeyboard = YES;
    self.scroll = [UIScrollView new];
    self.scroll.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    self.scroll.keyboardDismissMode = UIScrollViewKeyboardDismissModeOnDrag;
    [self.view addSubview:self.scroll];
    self.brand = [[UIImageView alloc] initWithImage:[UIImage imageNamed:@"lockup"]];
    self.brand.contentMode = UIViewContentModeScaleAspectFit;
    self.brand.isAccessibilityElement = YES;
    self.brand.accessibilityLabel = @"Ummka";
    self.brand.accessibilityIdentifier = @"password-brand";
    [self.scroll addSubview:self.brand];

    self.card = [UIStackView new];
    self.card.axis = UILayoutConstraintAxisVertical;
    self.card.spacing = 8;
    self.card.layoutMarginsRelativeArrangement = YES;
    self.card.insetsLayoutMarginsFromSafeArea = NO;
    self.card.backgroundColor = UIColor.systemBackgroundColor;
    self.card.layer.cornerRadius = 20;
    [self.scroll addSubview:self.card];
    [self addServerHeader];
    NSUInteger start = self.card.arrangedSubviews.count;
    UILabel *title = [self label:self.russian ? @"Вход по паролю" : @"Sign in with password"
                         style:UIFontTextStyleTitle3];
    title.accessibilityTraits |= UIAccessibilityTraitHeader;
    [self.card setCustomSpacing:14 afterView:title];
    self.refusal = [self errorLabel];
    self.login = [self field:self.identifier type:UITextContentTypeUsername];
    self.missingLogin = [self errorLabel];
    self.login.keyboardType = UIKeyboardTypeEmailAddress;
    self.login.returnKeyType = UIReturnKeyNext;
    self.password = [self field:self.russian ? @"Пароль" : @"Password" type:UITextContentTypePassword];
    self.error = [self errorLabel];
    self.password.returnKeyType = UIReturnKeyGo;
    self.eye = [self icon:@"eye" title:@"" action:@selector(togglePassword)];
    self.password.rightView = self.eye;
    self.password.rightViewMode = UITextFieldViewModeAlways;
    [self hidePassword];

    self.credentials = [self.card.arrangedSubviews subarrayWithRange:
        NSMakeRange(start, self.card.arrangedSubviews.count - start)];
    start = self.card.arrangedSubviews.count;
    [self label:self.russian ? @"Код подтверждения" : @"Verification code"
        style:UIFontTextStyleTitle3].accessibilityTraits |= UIAccessibilityTraitHeader;
    self.lead = [self label:@"" style:UIFontTextStyleSubheadline];
    self.lead.textColor = UIColor.secondaryLabelColor;
    [self.card setCustomSpacing:16 afterView:self.lead];
    self.code = [self field:self.russian ? @"Код из приложения" : @"Authenticator code" type:UITextContentTypeOneTimeCode];
    self.code.accessibilityIdentifier = @"verification-code";
    self.code.keyboardType = UIKeyboardTypeASCIICapableNumberPad;
    self.code.returnKeyType = UIReturnKeyGo;
    self.row = [[UIStackView alloc] initWithArrangedSubviews:@[self.code]];
    self.row.spacing = 12;
    [self.code setContentHuggingPriority:UILayoutPriorityDefaultLow - 1 forAxis:UILayoutConstraintAxisHorizontal];
    [self.card addArrangedSubview:self.row];
    self.codeError = [self errorLabel];
    self.hint = [self label:self.russian ? @"Можно вставить код целиком. Пробелы и дефисы уберём."
                                        : @"Paste the full code. Spaces and hyphens are ignored."
                     style:UIFontTextStyleFootnote];
    self.hint.textColor = UIColor.secondaryLabelColor;
    [self.card setCustomSpacing:16 afterView:self.hint];
    self.challenge = [self.card.arrangedSubviews subarrayWithRange:
        NSMakeRange(start, self.card.arrangedSubviews.count - start)];
    for (UIView *item in self.challenge) item.hidden = YES;

    self.submit = [UIButton buttonWithType:UIButtonTypeSystem];
    self.submit.configuration = UIButtonConfiguration.filledButtonConfiguration;
    self.submit.tintColor = [UIColor colorWithRed:0.12 green:0.42 blue:0.40 alpha:1];
    self.submit.titleLabel.numberOfLines = 0;
    [self.submit.heightAnchor constraintGreaterThanOrEqualToConstant:48].active = YES;
    [self.submit addTarget:self action:@selector(signIn) forControlEvents:UIControlEventTouchUpInside];
    [self.card addArrangedSubview:self.submit];
    [self edited];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(resignActive:)
        name:UIApplicationWillResignActiveNotification object:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(becameActive:)
        name:UIApplicationDidBecomeActiveNotification object:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keyboardChanged:)
        name:UIKeyboardWillChangeFrameNotification object:nil];
}

- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    if (!self.confirming && self.view.safeAreaLayoutGuide.layoutFrame.size.width >= 520 && !self.busy && !self.password.isFirstResponder) {
        [self.login becomeFirstResponder];
    }
}

- (void)viewDidDisappear:(BOOL)animated {
    [super viewDidDisappear:animated];
    if (!self.presentingViewController && self.action) [self close];
}

- (void)resignActive:(NSNotification *)notification {
    [self hidePassword];
    self.code.secureTextEntry = YES;
}

- (void)becameActive:(NSNotification *)notification {
    self.code.secureTextEntry = NO;
}

- (void)keyboardChanged:(NSNotification *)notification {
    [self.view setNeedsLayout];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    BOOL dark = self.traitCollection.userInterfaceStyle == UIUserInterfaceStyleDark;
    self.sky.image = [UIImage imageNamed:dark ? @"aurora-night" : @"aurora"];
    self.sky.frame = self.view.bounds;
    CGRect safe = self.view.safeAreaLayoutGuide.layoutFrame;
    CGFloat width = safe.size.width;
    CGFloat left = CGRectGetMinX(safe);
    CGRect keyboard = self.view.keyboardLayoutGuide.layoutFrame;
    if (CGRectGetMinY(keyboard) >= CGRectGetMaxY(safe)) keyboard = CGRectZero;
    CGFloat top = headerTop(safe, keyboard);
    self.back.frame = CGRectMake(left + 4, top, 44, 44);
    CGRect viewport = CGRectMake(left, top + 48, width, MAX(1, CGRectGetHeight(self.view.bounds) - top - 48));
    CGRect band = visibleBand(viewport, keyboard);
#if TARGET_OS_SIMULATOR && defined(UMMKA_PASSWORD_PROBE)
    if (self.confirming && [NSProcessInfo.processInfo.environment[@"UMMKA_IOS_SESSION_CHECK"] isEqual:@"password-switch"]) {
        band.size.height = MIN(band.size.height, 240);
    } else if (!self.refusal.hidden) {
        band.size.height = MIN(band.size.height, 120);
    }
#endif
    self.scroll.frame = band;
    CGFloat height = CGRectGetHeight(self.scroll.bounds);
    BOOL sheet = width < 520;
    BOOL beside = width >= 800 && width > safe.size.height;
    CGFloat w = sheet ? width : MIN(440, beside ? width * 0.44 : width - 48);
    CGFloat x = beside ? width - w - width * 0.04 : (width - w) / 2;
    CGFloat inset = sheet ? 16 : 26;
    self.card.layoutMargins = UIEdgeInsetsMake(18, inset, sheet ? 30 + self.view.safeAreaInsets.bottom : 26, inset);
    self.card.layer.maskedCorners = sheet ? kCALayerMinXMinYCorner | kCALayerMaxXMinYCorner :
        kCALayerMinXMinYCorner | kCALayerMaxXMinYCorner | kCALayerMinXMaxYCorner | kCALayerMaxXMaxYCorner;
    CGFloat content = w - 2 * inset;
    CGFloat codeHeight = MAX(46, self.code.intrinsicContentSize.height);
    CGFloat submitHeight = MAX(48, [self.submit sizeThatFits:CGSizeMake(content, CGFLOAT_MAX)].height);
    CGFloat explanation = [self.hint sizeThatFits:CGSizeMake(content, CGFLOAT_MAX)].height;
    if (!self.codeError.hidden) explanation += self.card.spacing +
        [self.codeError sizeThatFits:CGSizeMake(content, CGFLOAT_MAX)].height;
    CGFloat span = codeHeight + self.card.spacing + explanation + 16 + submitHeight;
    if (self.confirming && span + 12 >= height) {
        CGFloat digits = [@"888888" sizeWithAttributes:@{NSFontAttributeName: self.code.font}].width + 26;
        CGFloat button = [self.submit sizeThatFits:CGSizeMake(CGFLOAT_MAX, CGFLOAT_MAX)].width;
        self.row.axis = ceil(digits + self.row.spacing + button) <= content
            ? UILayoutConstraintAxisHorizontal : UILayoutConstraintAxisVertical;
        if (self.submit.superview != self.row) [self.row addArrangedSubview:self.submit];
    } else if (self.submit.superview != self.card) {
        [self.card addArrangedSubview:self.submit];
    }
    CGFloat h = ceil([self.card systemLayoutSizeFittingSize:CGSizeMake(w, 0)
          withHorizontalFittingPriority:UILayoutPriorityRequired
          verticalFittingPriority:UILayoutPriorityFittingSizeLevel].height);
    CGFloat logo = beside ? 88 : sheet ? 44 : 64;
    BOOL compact = !beside && (height <= 480 || height < h + logo + 40);
    CGFloat gap = beside || compact ? 0 : logo + 26;
    CGFloat y = sheet ? MAX(gap, height - h) : MAX(12 + gap, (height - h + gap) / 2);
    self.card.frame = CGRectMake(x, y, w, h);
    UIView *host = compact ? self.view : self.scroll;
    if (self.brand.superview != host) [host addSubview:self.brand];
    self.brand.frame = compact ? CGRectMake(left + 52, top + 8, MAX(0, width - 104), 28)
        : beside ? CGRectMake(16, (height - logo) / 2, x - 64, logo)
        : CGRectMake(0, sheet ? (y - logo) / 2 : y - gap, width, logo);
    self.scroll.contentSize = CGSizeMake(width, y + h + (sheet ? 0 : 12));
    [self.card layoutIfNeeded];
    for (UITextField *field in @[self.login, self.password, self.code]) {
        field.layer.borderColor = (field.isFirstResponder ? self.submit.tintColor : UIColor.secondaryLabelColor).CGColor;
        if (!field.isFirstResponder) continue;
        CGRect rect = [field convertRect:field.bounds toView:self.scroll];
        UILabel *problem = field == self.login ? self.missingLogin : self.error;
        if (self.confirming) problem = self.codeError;
        else if (!self.refusal.hidden) problem = self.refusal;
        if (self.submit.superview == self.row) rect = [self.row convertRect:self.row.bounds toView:self.scroll];
        if (!problem.hidden) {
            CGRect error = [problem convertRect:problem.bounds toView:self.scroll];
            CGRect both = CGRectUnion(rect, error);
            // A refusal above the login can be far from the password.
            // Keep the field in reach even when the explanation cannot fit.
            if (both.size.height <= height || CGRectGetMinY(error) >= CGRectGetMinY(rect)) rect = both;
            rect.size.height = MIN(rect.size.height, height);
        }
        CGFloat bottom = CGRectGetMaxY([self.submit convertRect:self.submit.bounds toView:self.scroll]);
        if (bottom - rect.origin.y < height - 12) rect.size.height = MAX(rect.size.height, bottom - rect.origin.y + 8);
        [self.scroll scrollRectToVisible:rect animated:NO];
    }
}

- (void)textFieldDidBeginEditing:(UITextField *)field {
    [self.view setNeedsLayout];
}

- (BOOL)hasLogin {
    return [self.login.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length > 0;
}

- (BOOL)textField:(UITextField *)field shouldChangeCharactersInRange:(NSRange)range replacementString:(NSString *)text {
    if (self.busy) return NO;
    if (field != self.code) return YES;
    if (text.length > 16) return NO;
    NSString *digits = stripCodeSeparators(text);
    NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"0123456789"].invertedSet;
    if ([digits rangeOfCharacterFromSet:invalid].location != NSNotFound) return NO;
    return field.text.length - range.length + digits.length <= 6;
}

- (BOOL)textFieldShouldReturn:(UITextField *)field {
    if (self.busy) return NO;
    UILabel *problem;
    if ((field == self.login || field == self.password) && ![self hasLogin]) {
        [self.login becomeFirstResponder];
        problem = self.missingLogin;
        problem.text = self.russian ? @"Введите логин." : @"Enter your login.";
    } else if (field == self.login) {
        [self.password becomeFirstResponder];
        return NO;
    } else if (field == self.password && !self.password.text.length) {
        problem = self.error;
        problem.text = self.russian ? @"Введите пароль." : @"Enter your password.";
    } else if (field == self.code && !self.submit.enabled) {
        problem = self.codeError;
        problem.text = field.text.length
            ? (self.russian ? @"Код состоит из 6 цифр." : @"The code must contain six digits.")
            : (self.russian ? @"Введите код из приложения." : @"Enter your authenticator code.");
    } else {
        [self signIn];
        return NO;
    }
    self.refusal.hidden = self.error.hidden = self.missingLogin.hidden = YES;
    problem.hidden = NO;
    [self.view setNeedsLayout];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification, problem.text);
    return NO;
}

- (void)hidePassword {
    if (!self.password.secureTextEntry) self.password.secureTextEntry = YES;
    self.eye.accessibilityLabel = self.russian ? @"Показать пароль" : @"Show password";
    [self.eye setImage:[UIImage systemImageNamed:@"eye"] forState:UIControlStateNormal];
}

- (void)togglePassword {
    if (!self.password.secureTextEntry) return [self hidePassword];
    self.password.secureTextEntry = NO;
    self.eye.accessibilityLabel = self.russian ? @"Скрыть пароль" : @"Hide password";
    [self.eye setImage:[UIImage systemImageNamed:@"eye.slash"] forState:UIControlStateNormal];
}

- (void)edited {
    self.refusal.hidden = self.error.hidden = self.missingLogin.hidden = YES;
    self.codeError.hidden = YES;
    NSString *title;
    if (self.confirming) {
        NSString *digits = stripCodeSeparators(self.code.text);
        if (![digits isEqual:self.code.text]) self.code.text = digits;
#if TARGET_OS_SIMULATOR && defined(UMMKA_PASSWORD_PROBE)
        // Capture the empty field at XXXL first, then stress the pasted code at AX M.
        if (digits.length && [NSProcessInfo.processInfo.environment[@"UMMKA_IOS_SESSION_CHECK"] isEqual:@"password-login"])
            self.traitOverrides.preferredContentSizeCategory = UIContentSizeCategoryAccessibilityMedium;
#endif
        NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"0123456789"].invertedSet;
        self.submit.enabled = !self.busy && digits.length == 6 && [digits rangeOfCharacterFromSet:invalid].location == NSNotFound;
        title = self.busy ? (self.russian ? @"Проверяем…" : @"Checking…") : (self.russian ? @"Подтвердить" : @"Confirm");
    } else {
        self.submit.enabled = !self.busy && self.password.text.length && [self hasLogin];
        title = self.busy ? (self.russian ? @"Входим…" : @"Signing in…") : (self.russian ? @"Войти" : @"Sign in");
    }
    [self.submit setTitle:title forState:UIControlStateNormal];
    [self.view setNeedsLayout];
}

- (void)setBusy:(BOOL)busy {
    _busy = busy;
    self.login.enabled = self.password.enabled = self.eye.enabled = self.back.enabled = !busy;
    [self edited];
}

- (void)signIn {
    if (!self.action || self.busy || !self.submit.enabled) return;
    [self hidePassword];
    self.busy = YES;
    if (self.confirming) self.action(nil, nil, self.code.text);
    else self.action(self.login.text, self.password.text, nil);
}

- (NSArray<UIKeyCommand *> *)keyCommands {
    return @[
        [UIKeyCommand keyCommandWithInput:UIKeyInputEscape modifierFlags:0 action:@selector(goBack)],
        [UIKeyCommand keyCommandWithInput:@"[" modifierFlags:UIKeyModifierCommand action:@selector(goBack)]
    ];
}

- (BOOL)accessibilityPerformEscape {
    if (self.busy) return NO;
    [self goBack];
    return YES;
}

- (void)goBack {
    if (self.busy || !self.action) return;
    if (self.confirming) {
        self.busy = YES;
        self.action(nil, nil, nil);
    } else {
        [self close];
    }
}

- (void)close {
    self.login.text = self.password.text = self.code.text = @"";
    if (self.action) self.action(nil, nil, nil);
    self.action = nil;
}
@end

bool UmmkaOpenPassword(UIView *view, NSString *attempt, NSString *server, NSString *site,
                       NSString *label, bool russian, int appearance, PasswordAction action) {
    UIViewController *root = view.window.rootViewController;
    if (!root || root.presentedViewController || active) return false;
    UmmkaPasswordView *page = [UmmkaPasswordView new];
    page.attempt = attempt;
    page.server = server;
    page.site = site;
    page.identifier = label;
    page.russian = russian;
    page.action = action;
    page.overrideUserInterfaceStyle = (UIUserInterfaceStyle)appearance;
#if TARGET_OS_SIMULATOR && defined(UMMKA_PASSWORD_PROBE)
    if ([NSProcessInfo.processInfo.environment[@"UMMKA_IOS_SESSION_CHECK"] isEqual:@"password-login"]) {
        page.overrideUserInterfaceStyle = UIUserInterfaceStyleDark;
        page.traitOverrides.preferredContentSizeCategory = UIContentSizeCategoryExtraExtraExtraLarge;
        // XCTest cannot reliably drive the floating edit menu after rotation.
        // Invoke UIKit's paste action once, without ever setting the field value.
        int token;
        notify_register_dispatch("app.ummka.check.paste", &token, dispatch_get_main_queue(), ^(int registration) {
            notify_cancel(registration);
            if (!active.confirming || !active.code.isFirstResponder) return;
            [UIPasteboard.generalPasteboard setItems:@[@{@"public.utf8-plain-text": @"24\u202f68-10"}]
                options:@{UIPasteboardOptionLocalOnly: @YES,
                          UIPasteboardOptionExpirationDate: [NSDate dateWithTimeIntervalSinceNow:60]}];
            [active.code paste:nil];
        });
    }
#endif
    page.modalPresentationStyle = UIModalPresentationFullScreen;
    active = page;
    [root presentViewController:page animated:NO completion:nil];
    if (root.presentedViewController == page) return true;
    active = nil;
    page.action = nil;
    return false;
}

void UmmkaPasswordStep(NSString *attempt, bool code, NSString *message, bool rejected) {
    UmmkaPasswordView *page = active;
    if (![page.attempt isEqual:attempt]) return;
    BOOL opened = !page.confirming && code;
    BOOL returned = page.confirming && !code && message.length;
    if (page.confirming != code) {
#if TARGET_OS_SIMULATOR && defined(UMMKA_PASSWORD_PROBE)
        if (code && [NSProcessInfo.processInfo.environment[@"UMMKA_IOS_SESSION_CHECK"] isEqual:@"password-switch"]) {
            page.traitOverrides.preferredContentSizeCategory = UIContentSizeCategoryAccessibilityExtraExtraExtraLarge;
        }
#endif
        page.confirming = code;
        page.password.text = page.code.text = @"";
        for (UIView *item in page.credentials) item.hidden = code;
        for (UIView *item in page.challenge) item.hidden = !code;
        page.lead.text = code ? [NSString stringWithFormat:
            page.russian ? @"Сервер просит код из приложения-аутентификатора для %@." : @"Enter the authenticator code for %@.",
            [page.login.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]] : @"";
    }
    if (opened) page.code.accessibilityLabel = [NSString stringWithFormat:@"%@. %@",
        page.russian ? @"Код из приложения" : @"Authenticator code", page.lead.text];
    if (!code) page.code.accessibilityLabel = nil;
    if (code && rejected) page.code.text = @"";
    page.busy = NO;
    BOOL retry = code && message.length && page.submit.enabled;
    if (retry) [page.submit setTitle:page.russian ? @"Повторить" : @"Retry" forState:UIControlStateNormal];
    UILabel *problem = code ? page.codeError : returned ? page.refusal : page.error;
    problem.text = message;
    problem.hidden = !message.length;
    [page.view setNeedsLayout];
    [page.view layoutIfNeeded];
    UITextField *field = code ? page.code : page.password;
    [field becomeFirstResponder];
    if (!code && rejected) [field selectAll:nil];
    if (opened) UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification, page.code);
    if (retry) UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification, page.submit);
    if (message.length) UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification, message);
}

void UmmkaClosePassword(NSString *attempt) {
    UmmkaPasswordView *page = active;
    if (![page.attempt isEqual:attempt]) return;
    active = nil;
    page.action = nil;
    [page close];
    [page dismissViewControllerAnimated:NO completion:nil];
}
