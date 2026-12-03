import uuid
from django.contrib.auth.models import AbstractUser, BaseUserManager
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower

from .limits import MAX_CATCH_MASS_KG, MAX_CATCH_QUANTITY, MAX_GEAR_LENGTH, MAX_PLACE_LENGTH

class UserManager(BaseUserManager):
    use_in_migrations = True
    def create_user(self, email, password=None, **extra):
        user = self.model(email=self.normalize_email(email).lower().strip(), **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user
    def create_superuser(self, email, password=None, **extra):
        return self.create_user(email, password, is_staff=True, is_superuser=True, **extra)

class User(AbstractUser):
    username = None
    email = models.EmailField(unique=True)
    avatar_version = models.UUIDField(null=True, editable=False)
    revision = models.PositiveBigIntegerField(default=0)
    USERNAME_FIELD = 'email'
    REQUIRED_FIELDS = []
    objects = UserManager()
    class Meta:
        constraints = [models.UniqueConstraint(Lower('email'), name='user_email_case_unique')]


class EmailChallenge(models.Model):
    session_binding = models.CharField(max_length=64, unique=True)
    challenge_id = models.UUIDField(default=uuid.uuid4, unique=True)
    email = models.EmailField()
    user = models.ForeignKey(User, null=True, blank=True, on_delete=models.CASCADE)
    password_proof = models.CharField(max_length=128)
    code_digest = models.CharField(max_length=64)
    attempts = models.PositiveSmallIntegerField(default=0)
    issued_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    flow_expires_at = models.DateTimeField(db_index=True)


class ProfileAvatar(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, primary_key=True)
    image = models.BinaryField()


class Trip(models.Model):
    owner = models.ForeignKey(User, on_delete=models.CASCADE, related_name='trips')
    uuid = models.UUIDField(default=uuid.uuid4)
    place = models.CharField(max_length=MAX_PLACE_LENGTH, blank=True)
    date = models.DateField(null=True)
    had_catch = models.BooleanField(default=False)
    weather = models.CharField(max_length=500, blank=True)
    gear = models.CharField(max_length=MAX_GEAR_LENGTH, blank=True)
    notes = models.TextField(blank=True)
    latitude = models.DecimalField(max_digits=10, decimal_places=7, null=True)
    longitude = models.DecimalField(max_digits=10, decimal_places=7, null=True)
    version = models.PositiveBigIntegerField(default=1)
    deleted = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)
    class Meta:
        constraints = [models.UniqueConstraint(fields=['owner', 'uuid'], name='owner_trip_unique'), models.CheckConstraint(condition=Q(version__gte=1), name='trip_positive_version')]
        indexes = [models.Index(fields=['owner', 'date'])]

class Catch(models.Model):
    trip = models.ForeignKey(Trip, on_delete=models.CASCADE, related_name='catches')
    position = models.PositiveSmallIntegerField()
    species = models.CharField(max_length=100)
    quantity = models.PositiveIntegerField()
    mass_kg = models.DecimalField(max_digits=7, decimal_places=3, null=True)
    class Meta:
        ordering = ['position']
        constraints = [
            models.CheckConstraint(
                condition=Q(quantity__gte=1, quantity__lte=MAX_CATCH_QUANTITY),
                name='catch_valid_quantity',
            ),
            models.CheckConstraint(
                condition=Q(mass_kg__isnull=True) | Q(mass_kg__gt=0, mass_kg__lte=MAX_CATCH_MASS_KG),
                name='catch_valid_mass',
            ),
        ]

class Receipt(models.Model):
    owner = models.ForeignKey(User, on_delete=models.CASCADE)
    operation_id = models.UUIDField()
    request_hash = models.CharField(max_length=64)
    response = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        constraints = [models.UniqueConstraint(fields=['owner', 'operation_id'], name='owner_operation_unique')]

class Change(models.Model):
    owner = models.ForeignKey(User, on_delete=models.CASCADE)
    revision = models.PositiveBigIntegerField()
    snapshot = models.JSONField()
    class Meta:
        constraints = [models.UniqueConstraint(fields=['owner', 'revision'], name='owner_revision_unique')]
        ordering = ['revision']

class ServerState(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1)
    generation = models.UUIDField(default=uuid.uuid4)

class RateLimit(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    count = models.PositiveIntegerField(default=0)
    window = models.BigIntegerField()
